// Unit tests for classifyVerification() — the shared build/test/lint classifier used
// by backpressure-tracker (PostToolUse) and backpressure-failure-tracker.
//
// Run: node --test .omp/extensions/harness/tests/backpressure-patterns.test.mjs
//
// Regression focus: a `2>&1` (or `>&2`, `&>file`) redirection must NOT be mistaken for
// a backgrounding `&` operator by the top-level splitter, otherwise a reliable `&&`
// chain like `npm test 2>&1 && deploy` is wrongly judged passReliable=false and a real
// PASS is never recorded (fail-safe, but needless friction — it forces a skip override).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyVerification } from '../gates/backpressure-patterns.mjs';

test('classifies verification commands by type', () => {
  for (const [cmd, type] of [
    ['npm test', 'test'],
    ['npm t', 'test'],
    ['pnpm test:unit', 'test'],
    ['node --test', 'test'],
    ['node --test tests/x.test.mjs', 'test'],
    ['pytest', 'test'],
    ['python -m pytest', 'test'],
    ['jest', 'test'],
    ['vitest', 'test'],
    ['npm run lint', 'lint'],
    ['tsc --noEmit', 'lint'],
    ['eslint', 'lint'],
    ['npm run build', 'build'],
    ['tsc', 'build'],
    ['make', 'build'],
  ]) {
    const r = classifyVerification(cmd);
    assert.equal(r.isVerification, true, `should be verification: ${cmd}`);
    assert.equal(r.type, type, `type for: ${cmd}`);
  }
});

test('non-verification commands are not classified', () => {
  for (const cmd of [
    'echo "npm test"',          // quoted data
    'grep "npm test" file',
    'git commit -m "run npm test"',
    'npx tsc-alias',            // not tsc
    './make-release.sh',        // not make
    'cd src && ls',
    '',
  ]) {
    assert.equal(classifyVerification(cmd).isVerification, false, `should NOT be verification: ${cmd}`);
  }
});

test('passReliable is true only when success is trustworthy', () => {
  for (const cmd of [
    'npm test',                              // bare
    'npm test && deploy',                    // && chain
    'cd app && npm test',                    // matched segment last, no trailing op
    'npm test > out.log',                    // redirection only
    'npm test 2>&1',                         // fd-dup redirection (the & is NOT an operator)
    'npm test 2>&1 && deploy',               // <-- regression: 2>&1 must not break the && chain
    'npm test >out 2>&1 && echo ok',
    'npm test >& out.log',                   // >& redirection
    'npm test &> out.log',                   // &> redirection
    'bash -c "npm test"',                    // reliable inner
  ]) {
    assert.equal(classifyVerification(cmd).passReliable, true, `should be passReliable: ${cmd}`);
  }
});

test('passReliable is false when an operator can swallow the failure', () => {
  for (const cmd of [
    'npm test || true',          // || swallows failure
    'npm test ; echo ok',        // ; — overall exit is the last command
    'npm test | tee log',        // pipe head exit discarded
    'npm test 2>&1 | tail -5',   // redirection then a real pipe
    'npm test &',                // genuinely backgrounded
    'npm test & echo started',   // backgrounded then next
    'npm test 2>&1 &',           // backgrounded AFTER a redirect — still unreliable
    'npm test \\>& echo ok',     // escaped literal `>` then real backgrounding `&` (not a redirect)
  ]) {
    const r = classifyVerification(cmd);
    assert.equal(r.isVerification, true, `still a verification: ${cmd}`);
    assert.equal(r.passReliable, false, `should NOT be passReliable: ${cmd}`);
  }
});

// --- #176: a shell comment and a heredoc body are not commands. bash runs neither, so a
// verification written only there must not classify (it recorded PASS for a test that never ran).
// Every shape below was run through bash 5.2.21 with markers in place of the verification.
const read = (cmd) => classifyVerification(cmd);
const notVerification = (cmd) =>
  assert.equal(read(cmd).isVerification, false, `should NOT be verification: ${JSON.stringify(cmd)}`);
const reliableTest = (cmd) =>
  assert.deepEqual(read(cmd), { isVerification: true, type: 'test', passReliable: true }, JSON.stringify(cmd));
// Seen (its failure records FAIL) but never a source of PASS.
const failOnlyTest = (cmd) =>
  assert.deepEqual(read(cmd), { isVerification: true, type: 'test', passReliable: false }, JSON.stringify(cmd));

test('#176: a verification that sits inside a shell comment is not classified', () => {
  for (const cmd of [
    'echo ready # note; npm test',             // bash runs `echo ready` only
    'true # && npm test',
    'bash -c "echo ready # note; npm test"',   // the same comment inside a nested shell
    "bash -c 'true # && npm test'",
    'echo a;#b; npm test',                     // `;` ends the word, so `#` begins one
    'echo a\t# c; npm test',                   // so does a tab
    'echo a\n# c; npm test',                   // a newline
    'true &# c; npm test',                     // `&`
    'echo a |# c; npm test',                   // `|`
    '(# c; npm test\necho sub)',               // `(`
    '(echo a)# c; npm test',                   // and the `)` of a subshell
    'echo a \\\n# c; npm test',                // a backslash-newline joins the lines: `#` still begins a word
    "echo a # don't; npm test",                // a quote character inside a comment opens nothing
    'bash -c "true" # "; npm test"',           // a comment after the payload is not part of the payload
    '# npm test',
    'echo ready # npm test',
  ]) notVerification(cmd);
});

test('#176: a `#` that begins no comment hides nothing, and a comment after the verification changes nothing', () => {
  for (const cmd of [
    'echo "a # b"; npm test',        // quoted
    "echo 'a # b'; npm test",
    'echo a#b; npm test',            // inside a word
    'echo $# ; npm test',            // the positional-parameter count
    'echo ${#arr[@]}; npm test',     // an array length
    'echo $((2#101)); npm test',     // an arithmetic base
    'echo \\# x; npm test',          // escaped
    'echo \\ #x; npm test',          // after an ESCAPED blank: still inside the word
    'echo ""#x; npm test',           // after a closing quote: still inside the word
    'echo a\r#b; npm test',          // a CR is not shell whitespace
    'npm test # run the suite',
    "bash -c 'npm test -q' # '",     // a comment after a payload is not part of the payload
  ]) reliableTest(cmd);
});

test('#176: no command is passReliable that was not before — a drop never earns a PASS', () => {
  for (const cmd of [
    // bash runs the test alone in these; the operators in the comment made them unreliable before.
    'npm test # then; deploy',
    'npm test # || true',
    'npm test # | tee log',
    // The comment hid the payload and the subshell before: seen now, as a verification that can fail.
    'bash -c "npm test" # run',
    '(npm test) # c',
    // The line exits 0 and the test failed or never ran: the comment must not make that a PASS.
    'exit 0 && npm test # c; x',
    'sh -s || npm test # ); }',
    'npm test && a[ #foo ]=1 || true',            // a subscript is one word: bash sees no comment here
  ]) failOnlyTest(cmd);
});

test('#176: a verification that sits inside a heredoc body is not classified', () => {
  for (const cmd of [
    'cat <<EOF\nfoo; npm test\nEOF',
    'cat > run.sh <<EOF\nset -e; npm test\nEOF',
    'cat <<EOF\nfoo && npm test\nEOF',
    'cat <<EOF\n# note; npm test\nEOF',
    'cat <<EOF\nnpm test\nEOF',
    "cat <<'EOF'\nfoo; npm test\nEOF",                   // quoted delimiters
    'cat <<"EOF"\nfoo; npm test\nEOF',
    'cat <<\\EOF\nfoo; npm test\nEOF',
    'cat << EOF\nfoo; npm test\nEOF',                    // a blank before the delimiter
    'cat <<-EOF\n\tfoo; npm test\n\tEOF',                // <<- : tab-indented body and delimiter line
    'cat <<EOF\nfoo\n\tEOF\nbar; npm test\nEOF',         // without `-` a tab-indented delimiter line is body
    'cat <<EOF\nfoo \\\nEOF\nbar; npm test\nEOF',        // unquoted delimiter: a backslash-newline joins the `EOF` line away
    'cat <<EOF\n  foo; npm test\n  EOF',                 // no delimiter line at all: bash reads the body to the end
    "cat <<EOF\nit's; npm test\nEOF",                    // a quote character in the body opens nothing
    'cat <<EOF;\nnpm test\nEOF',                         // body text right after an operator is still body
    'cat <<A; cat <<B\na; npm test\nA\nb; npm test\nB',  // two heredocs on one line, read in order
    'cat <<EOF # c\nfoo; npm test\nEOF',                 // a comment on the heredoc's own line
    'bash -c "cat <<EOF\nfoo; npm test\nEOF"',           // inside a nested shell
  ]) notVerification(cmd);
});

test('#176: a heredoc hides only its body — the commands around it still classify', () => {
  for (const cmd of [
    'cat <<EOF && npm test\nbody\nEOF',                  // the rest of the heredoc's own line is command text
    'cat <<EOF\nbody\nEOF\nfoo; npm test',               // after the delimiter line the text is commands again
    'cat <<-EOF\n\tbody\n\tEOF\nfoo; npm test',          // <<- : the tab-indented delimiter line ends the body
    'cat <<-EOF\n\\\n\tEOF\ntrue; npm test',             // <<- strips the tabs that lead the JOINED line
    "cat <<'EOF'\nfoo \\\nEOF\nbar; npm test",           // quoted delimiter: a backslash-newline joins nothing
    'cat <<EOF\nfoo \\\\\nEOF\nbar; npm test',           // two backslashes escape each other, not the newline
    "cat <<''\nbody\n\nfoo; npm test",                   // an empty delimiter ends at the first empty line
    'cat <<< EOF\nfoo; npm test',                        // a here-string has no body
  ]) reliableTest(cmd);
});

test('#176: a heredoc a shell reads is executed — classified, but never passReliable', () => {
  for (const cmd of [
    'bash <<EOF\nnpm test\nEOF',
    'bash <<EOF\nfoo; npm test\nEOF',
    "sh -s <<'EOF'\ncd app && npm test\nEOF",
    'sudo bash -eu <<EOF\nnpm test\nEOF',
    '/bin/bash <<EOF\nnpm test\nEOF',
    'cat <<EOF | bash\nnpm test\nEOF',           // piped straight into a shell
    'echo a; bash <<EOF\nnpm test\nEOF',         // the body belongs to the segment that opened it
    'bash<<EOF\nnpm test\nEOF',                  // a redirection glued to the shell's name
    'bash>out.log<<EOF\nnpm test\nEOF',
    'bash&>out.log<<EOF\nnpm test\nEOF',
    '(bash)<<EOF\nnpm test\nEOF',
    '"bash" <<EOF\nnpm test\nEOF',               // a quoted or escaped name is the same program
    "'/bin/bash' <<'EOF'\ntrue; npm test\nEOF",
    '\\bash <<EOF\nnpm test\nEOF',
  ]) failOnlyTest(cmd);
  for (const cmd of [
    'bash <<EOF\necho hi\nEOF',                  // a shell, but no verification in the body
    'python3 - <<EOF\nfoo; npm test\nEOF',       // not a shell: the body is data
    'cat <<EOF | grep sh\nfoo; npm test\nEOF',
    'cat <<EOF; bash\nnpm test\nEOF',            // `;` is not a pipe: that bash does not read the heredoc
  ]) notVerification(cmd);
});

test('#176: dropping a comment or a heredoc body does not promote the next line (how a newline reads is unchanged)', () => {
  // Non-goal of #176: a newline is not a command separator to this classifier. These read
  // "no verification" before the change and still do, although bash runs `npm test` in each.
  for (const cmd of [
    '# note\nnpm test',
    'echo a; # c\nnpm test',
    'echo ready # note\nnpm test',
    'echo a # c\ntrue; # d\nnpm test',           // an empty segment after one that was not
    '\r # c\nnpm test',                          // a CR is trimmed like a blank
    'cat <<EOF;\nbody\nEOF\nnpm test',
  ]) notVerification(cmd);
  // In a command of more than one line a drop never makes the line MORE reliable than it was:
  // an operator inside the dropped part made these unreliable before, and they stay unreliable.
  for (const cmd of [
    'npm test # note; echo ok\ntrue',            // the exit is `true`'s
    'npm test <<EOF\na; b\nEOF\ntrue',
    'npm test\n<<EOF # c || true',               // the drop sits on a later line than the verification
    'npm test <<EOF\nyes; no\nEOF',
    'cat <<EOF; npm test\nfoo; bar\nEOF',
  ]) failOnlyTest(cmd);
});

test('#176: a command the scanner does not model is read both ways — no FAIL lost, no PASS gained', () => {
  // bash RUNS the verification in each: a `#` or `<<` inside a substitution, an expansion, a
  // conditional or a rewritten payload is not what it looks like to a flat scan, so the
  // verification stays seen (and is not a source of PASS).
  for (const cmd of [
    'echo ${x:-a # b}; npm test',
    'echo `echo a # b`; npm test',
    'echo "$(echo "a # b")"; npm test',
    'false && echo "$[ " #" ]"; npm test',                   // `$[…]` inside double quotes nests quotes of its own
    'echo $(date)#x; npm test',                              // `#` after a substitution is still inside the word
    'a=(1 2)#x; npm test',                                   // and after an array assignment
    'a[ 1<<2 ]=v\ntrue; npm test',                           // a subscript is one word: a shift, not a heredoc
    '[[ $b =~ ( #[0-9]+) ]] && echo m; npm test',            // a regex group is not a subshell
    'x=$(cat <<EOF\nfoo\nEOF) && npm test',                  // inside `$(…)` the `)` ends the heredoc
    'echo $((1<<2))\nfoo; npm test',                         // an arithmetic shift is not a heredoc
    '((x = 1<<3))\nfoo; npm test',
    'bash -c "echo \\"a #b\\"; npm test"',                   // the outer shell unescapes the payload first
    'bash -c "echo \\\\ # x; npm test"',                     // (`\\` becomes `\`, which escapes the blank before `#`)
    'bash -c "bash -c \'echo \\"a # b\\"; npm test\'"',      // …also for a payload nested inside it
    'bash <<EOF\necho \\\\ # ; npm test\nEOF',               // …and for a body under an unquoted delimiter
  ]) failOnlyTest(cmd);
  // The verification fails (or never runs) and the command still exits 0: unreliable before,
  // and no drop makes it reliable.
  for (const cmd of [
    'npm test ${X:- #1} || true',
    'npm test `true # note` || true',
    'npm test "$(echo "a # b")" || true',
    'npm test && [[ $msg =~ (#[0-9]+) ]] || echo none',
    'bash -c "npm test -t \\"issue #1\\" || true"',
    "bash -c 'npm test '\"' # '\"' || true'",                // quotes concatenated into one payload
    "bash -c 'echo '\"' # '\"'; npm test'",                  // (here the test runs: the `#` is quoted for the inner shell)
    'bash -c \'npm test # || true\' && true\ntrue',          // a drop inside a payload, text on a later line
    'npm test $(cat <<EOF\nx\nEOF) || true',
  ]) failOnlyTest(cmd);
  // Each construct on its own raises the second reading (a flat scan drops the test after the `#`).
  for (const cmd of [
    "echo $'a' # c; npm test",
    'echo $"a" # c; npm test',
    'echo $[1+2] # c; npm test',
    'echo "${x}" # c; npm test',
    'echo "`date`" # c; npm test',
    'f() { :; } # c; npm test',
    'cat <(true) # c; npm test',
    '(( x )) # c; npm test',
  ]) failOnlyTest(cmd);
});

test('#176: a `<<` the scanner cannot follow hides a body of unknown extent — never passReliable', () => {
  for (const cmd of [
    "cat <<$'EOF'\nfoo; npm test\nEOF",                  // bash runs nothing here: this read reliable before
    "npm test <<$'EOF' &&\nx\nEOF\nfalse || true",
    'cat <<"E$x"\nfoo; npm test\nE$x',                   // an expansion inside a double-quoted delimiter
    'cat <<A$(echo b)\nx\nA$(echo b)\nfoo; npm test',    // a delimiter holding a command substitution
    'cat <<EO\\\nF\nbody\nEOF\ntrue; npm test',          // a delimiter split by a backslash-newline
    'arr[1<<2]=v\nfoo; npm test',                        // a shift in a subscript: read both ways, like `$[1<<2]`
    'echo $[1<<2]\nfoo; npm test',
    "cat <<-'\tEOF'\nx\n\tEOF\ntrue; npm test",          // a tab leading the delimiter of a `<<-`
  ]) failOnlyTest(cmd);
  notVerification('cat <<"E\\"OF"\n"; npm test\nE"OF');   // an escaped quote in a delimiter, and bash runs nothing
});

// --- #181: what bash runs decides what is read. Every shape below was run through bash 5.2.21
// with an `npm` shim that records its arguments and fails on demand (2026-12-25).
test('#181: only the first word after `bash -c` is the script — the words after it are $0 and its arguments', () => {
  // bash runs `true` in each: the later words are not executed, so the success of the line is
  // no PASS. Each was read as a verification before #181 and still is one that can fail — a
  // command that was read is never dropped.
  for (const cmd of [
    'bash -c "true" "x; npm test"',
    'sh -c "true" "x; npm test"',
    "bash -c 'true' 'x; npm test'",
    'bash -c "true" "x" "y; npm test"',
    'bash -c "true" "x; npm test" && echo ok',
    'bash -c "true" "x; npm test # || true"',
    'bash -c "bash -c \'true\' \'x; npm test\'"',         // the same inside a nested shell
    'bash -c "ex"\\\n"it 0 && npm test"',                 // a word of several pieces is not taken apart: no script is read, no PASS
  ]) failOnlyTest(cmd);
  // Not read before either (the old reading knows no glued word), and no word of the script.
  notVerification('bash -c "true" "x; npm test>out.log $(date)"');
  // The script IS the verification and words or redirections follow it: bash runs it, so its
  // failure is recorded. None of these was read before, so none becomes a source of PASS.
  for (const cmd of [
    'bash -c "npm test" x',
    'bash -c "npm test" "x; true"',
    "bash -c 'npm test' \"arg\"",
    'bash -c "npm test" 2>&1',
    'bash -c "npm test">out.log',
    'bash -c "npm test" > out.log',
    'bash -c "npm test" "x"',                            // the old reading took `npm test" "x` for the script: no verification
  ]) failOnlyTest(cmd);
  // A process substitution glued to the word is no redirection that ends it: bash's script goes
  // on through it (`npm test/dev/fd/63 x`), so no script is read (review r5).
  notVerification("bash -c 'npm test'<(true)' x'");
  notVerification("bash -c 'npm test'<(true)");
  failOnlyTest("bash -c 'npm test'<(true)' x' && exit 0 && npm test");   // the `npm test` at the end never runs
  failOnlyTest('bash -c "npm test"<in.txt');             // ... and a redirection does end it
  failOnlyTest('bash -c "npm test"&>out.log');
  // The script is read where it is ONE plainly quoted piece. A word of several pieces is not
  // taken apart (it was no verification before either) ...
  for (const cmd of [
    'bash -c "npm"" test"',                              // bash runs `npm test`
    'bash -c "npm test"" -q"',
    "bash -c 'npm'\\ test",
  ]) notVerification(cmd);
  // ... and neither is a piece with a backslash, a backtick or a substitution in it: what was a
  // verification stays one, and cannot pass (bash runs the test in the first seven).
  for (const cmd of [
    'bash -c "echo \\"a\\"; npm test"',
    'bash -c "echo \\"go\\" && npm test"',
    'bash -c "cd $(pwd) && npm test"',
    'bash -c "cd ${APP_DIR:-.} && npm test"',
    'bash -c "cd `pwd` && npm test"',
    'bash -c "echo $[1+1] && npm test"',
    'bash -c "echo a\\\\b && npm test"',
    'bash -c "A=\\" x \\" exit 0 && npm test"',          // bash ends the script at `exit 0` (review r4)
    'bash -c "true || (echo \\")\\" && npm test && true)"',
  ]) failOnlyTest(cmd);
  // ... nor a piece that holds `$@`, the one expansion that makes several words inside double
  // quotes: with two positional parameters bash runs `bash -c 'true a' 'b && npm test'`, and the
  // test is text of `$0` (review r6). Without them it runs the test, and the text cannot tell.
  for (const cmd of [
    'set -- a b && bash -c "true $@ && npm test"',
    'set -- a b; sh -c "true $@ && npm test"',
    'bash -c "true $@ && npm test"',
  ]) failOnlyTest(cmd);
  // A script that is the only word, in one plain piece, is read as it was.
  for (const cmd of [
    'bash -c "npm test"',
    "sh -c 'npm test -q'",
    'bash -c "npm test" && echo ok',
    'bash -c "cd $HOME && npm test"',                    // a variable is no piece of its own
    'bash -c "echo $* $# $1 && npm test"',               // ... and neither are these: each is one word in the quotes
    "bash -c 'echo \"a\"; npm test'",                    // inside single quotes everything is the script
    "bash -c 'cd sub || exit 1; npm test'",
    'bash -c "true" "x" && npm test',                    // the test is a command of the outer line
    'bash -c "npm test " "x"',                           // read through both words before, as the script now
  ]) reliableTest(cmd);
  // What a script does with its arguments is not known — it may run them — so what was read
  // before #181 is still seen: bash runs the test in each of these, and its failure is recorded.
  for (const cmd of [
    "bash -c 'exec \"$@\"' -- bash -c 'true; npm test'",
    "bash -c 'eval \"$0\"' 'true; npm test'",
    "bash -c 'eval \"$1\"' _ 'true; npm test'",
    'bash -c "-e" "true; npm test"',                     // the first word is an option: the script is the next one
    'bash -c "exit 7" "$(true; npm test --x)"',          // the outer shell runs the substitution
  ]) failOnlyTest(cmd);
  // ... and it still holds the line back: no command is passReliable that was not before.
  for (const cmd of [
    'bash -c "true" "x; npm test"; npm test',            // (the `$0` word was the first verification then)
    'sh -c "true" "x && npm test"; npm test',
    'bash -c "true" "x; npm test" & npm test',
    'npm test<<EOF | bash && npm test\nnpm test\nEOF',   // the heredoc is fed to a shell: no PASS before, none now
    'make<<EOF | bash && npm test\nnpm test\nEOF',
  ]) failOnlyTest(cmd);
});

test('#181: a redirection glued to the verification word ends the word — seen, but not a source of PASS', () => {
  // bash runs the verification in each. None was read before, so a failure records FAIL and a
  // success records nothing (no command is passReliable that was not before).
  for (const cmd of [
    'npm test>out.log',
    'npm test>/dev/null',
    'npm test>>out.log',
    'npm test&>out.log',
    'npm test&>>out.log',
    'npm test<in.txt',
    'npm test>&2',
    'npm test>|out.log',
    'npm test<>in.txt',
    'npm test<<<x',
    'npm test<<EOF\nbody\nEOF',
    'npm test>out.log 2>&1',
    'npm test>out.log 2>err.log',
    'npm t>out.log',
    'CI=1 npm test>out.log',
    'npm test>out.log && echo ok',
    'npm test>out.log || true',
    'bash -c "npm test>out.log"',
  ]) failOnlyTest(cmd);
  for (const [cmd, type] of [['npm run lint>out.log', 'lint'], ['eslint>out.log', 'lint'], ['npm run build&>out.log', 'build'], ['make<in.txt', 'build']]) {
    assert.deepEqual(read(cmd), { isVerification: true, type, passReliable: false }, cmd);
  }
  // Read before #181 (as `tsc` with an argument), so read the same now.
  assert.deepEqual(read('tsc --noEmit>out.log'), { isVerification: true, type: 'build', passReliable: true });
  // No redirection ends the verification word here: bash runs something else. A process
  // substitution is none — the word goes on through it (`npm test/dev/fd/63`, review r6).
  for (const cmd of [
    'npm test2>err.log',         // `npm test2`, stdout to err.log: a digit is an fd only as a word of its own
    'npm test\\>out.log',        // escaped: `npm` gets the argument `test>out.log`
    'npm test">"out.log',        // quoted: the same
    'npm tester>out.log',
    'echo npm test>out.log',
    'npm test<(true)',
    'npm test>(cat)',
  ]) notVerification(cmd);
  // A redirection that is a word of its own is read as it was.
  for (const cmd of [
    'npm test > out.log',
    'npm test 2>&1',
    'npm test 2>err.log',
    'npm test >out.log 2>&1',
    'npm test &> out.log',
    'npm test <(true)',          // a word of its own: an argument, as it was
  ]) reliableTest(cmd);
});

test('#181: a segment read only since #181 records a failure — the PASS of a line still comes from what was read before', () => {
  // Each line was a reliable `test` before (the first segment was not read at all), and bash
  // runs it: a newly read segment ahead of the verification must not cost its PASS.
  for (const cmd of [
    'npm run lint>lint.log && npm test',
    'npm test>out.log && npm test',
    'npm test<in.txt; npm test',
    'npm run build&>build.log && npm test 2>&1 && echo ok',
    'bash -c "npm test -q" 2>&1; npm test -q',
    'bash -c "npm run lint" x && npm test',
    'bash -c "npm run lint>lint.log && npm test"',
    'bash -c "npm test>out.log"; npm test',              // a script whose only verification is newly read
    'bash <<EOF && npm test\nnpm test>out.log\nEOF',     // ... and a fed heredoc whose only one is
  ]) reliableTest(cmd);
  // ... and what follows the verification that was read before still decides.
  for (const cmd of [
    'npm run lint>lint.log && npm test | cat',
    'npm run lint>lint.log && npm test; echo ok',
    'npm run lint>lint.log && true || npm test',
  ]) assert.equal(read(cmd).passReliable, false, cmd);
  // With no such segment the line is seen, as a verification of the kind of its first, and cannot pass.
  assert.deepEqual(read('npm run lint>lint.log && npm test>out.log'), { isVerification: true, type: 'lint', passReliable: false });
});

// The rest of #181: a verification bash may skip while the line still exits 0. The classifier
// cannot know how the command before it ends and does not parse the shell, so the text of the
// line decides (user decisions 2026-12-26: the operator RIGHT BEFORE the verification, `exec`
// with `exit`; 2026-12-28: the letters of the three words anywhere in a segment ahead, a `(`
// anywhere behind a `||`). Run through bash 5.2.21 and, for `return`, dash 0.5.12 with the same
// `npm` shim (2026-12-26, 2026-12-28).
test('#181: a verification right after `||` runs only when what precedes it fails — not a source of PASS', () => {
  for (const cmd of [
    'true || npm test',                       // bash runs no test down to the last seven lines, and exits 0
    ': || npm test',
    'ls || npm test',
    '[ -d sub ] || npm test',
    'cd sub || npm test',
    'false || true || npm test',
    'true || npm test && echo ok',
    'true || echo x | npm test',              // the `||` skips the whole pipeline
    'true || echo x |& npm test',
    // ... and where a pipeline begins is not worked out: an operator inside a group, a `[[ … ]]`
    // or a substitution is one to the split. With a `|` right before the test, a `||` anywhere
    // ahead of it is enough.
    'true || { echo a; } | npm test',
    'true || { echo a; } 2>/dev/null | npm test',
    'true || { echo a; } |& npm test',
    'true || if true; then :; fi | npm test',
    'true || for i in 1; do :; done | npm test',
    'true || case x in x) true ;; esac | npm test',
    'true || [[ -n a && -n b ]] | npm test',
    'true || echo `echo a; echo b` | npm test',
    'true || echo ${x:-a; b} | npm test',
    'true || echo x <&0 | npm test',          // (the split takes the `&` of `<&` for an operator)
    'true ||\nnpm test',
    // A line continuation is gone before bash reads the operators, and the split reads them with
    // it in place: `|\⏎|` is `||`, `|\⏎&` is `|&`, `>\⏎&1` is `>&1`, `&\⏎>` is `&>` (review r5).
    // Bash runs no test in these seven either.
    'true |\\\n| npm test',
    'true |\\\n\\\n| npm test',
    'true || echo x |\\\n& npm test',
    'true || echo x |\\\n\\\n& npm test',
    'true || echo x >\\\n&1 | npm test',
    'true || echo x &\\\n>/dev/null | npm test',
    "bash -c 'true || echo x |\\\n& npm test'",
    'true || bash -c "npm test"',
    'bash -c "true || npm test"',
    '(true || npm test && true)',
    // A `||` before a group that holds the test skips the group. Which paren opens what is not
    // worked out: a `(` anywhere between a `||` and the test is enough.
    'true || (true && npm test && true)',
    'true || (true; npm test && true)',
    'true || echo x | (cat && npm test && true)',
    'true || (a && (b && npm test && true) && c)',
    '(true || (true && npm test && true))',
    'true || (case x in a) (true) ;; esac && npm test && true)',
    'true || ({ :; } && npm test && true)',
    'true || (if true; then { :; }; fi && npm test )',
    'true || (! { true; } && npm test )',
    'true || (echo ${x:-)} && npm test && true)',
    'true || (echo "$(echo ")")" && npm test && true)',
    'true || x=$(true && npm test && true)',
    'true && false || npm test',              // here and below the test does run: the text cannot tell
    '! true || npm test',
    'false || npm test',                      // the fourth "as it is" shape of the issue: unreliable by the decision
    'true || (echo a && echo b) && npm test', // the group is closed before the test — and that is not worked out
    'true || echo "(" && npm test',           // ... nor that a paren is quoted
    'cd sub || (echo no; exit 1); npm test',
    'a=1 || b=2; x=$(pwd); npm test',
  ]) failOnlyTest(cmd);
  // A line continuation that does not follow a space or a tab joins what stands around it into
  // one token: an operator (`|\⏎|` above), or a word — `CI=1\⏎npm` is an assignment, and bash
  // runs the `test` builtin, which succeeds (review r6). What it joins is not worked out:
  // wherever one stands, in quotes or not, the line records no PASS (user decisions 2026-12-28,
  // 2026-12-29). Bash runs no test in the first two ...
  for (const cmd of [
    'CI=1\\\nnpm test --silent',
    'CI=1\\\nnpm test --silent && echo ok',
    // ... and runs it in these.
    'echo a |\\\n cat && npm test',
    'echo a >\\\nout.log && npm test',
    'npm test &&\\\n echo ok',
    'echo a;\\\n echo b && npm test',
    'cat <\\\nin.txt && npm test',
    'echo "a |\\\n b" && npm test',            // ... in quotes too: the text is not taken apart
    'echo a\\\n && npm test',                  // a line broken right behind a word
    'npm test -q\\\n && echo ok',
    'echo a\\\\\\\n && npm test',              // three backslashes: a backslash, and a continuation glued to it
    'echo \\\\\\\nx && npm test',              // ... behind a blank too: `\x` is one word
  ]) failOnlyTest(cmd);
  // ... and so does a `||` that is over before the pipeline of the test begins.
  for (const cmd of [
    'cd sub || exit 1; echo y | npm test',
    'a=1 || b=2; yes | npm test',
    'true || echo a & echo b | npm test',
  ]) failOnlyTest(cmd);
  // `&&` and `||` group from the left: only the operator right before the verification can skip
  // it while the line succeeds. A `||` further left, with no `(` behind it and no `|` right
  // before the verification, leaves the line as it was.
  for (const cmd of [
    'true || false && npm test',
    'cd sub || exit 1; npm test',
    'cd ${APP_DIR:-.} || exit 1; npm test',
    'cd "${APP_DIR}" || exit 1; npm test',
    'cd `dirname $0` || exit 1; npm test',
    'cd "$(dirname "$0")" || exit 1; npm test',   // a paren BEFORE the `||` opens nothing the `||` could skip
    'echo a || echo b; npm test',
    'true || echo a & npm test',
    'true || echo a | cat & npm test',        // the pipeline goes to the background; the test runs
    'cd sub \\\n&& npm test',                  // a continuation behind a blank joins nothing
    'cd sub\t\\\n&& npm test',
    'npm test \\\n  --watch=false',
    'echo "a |\\\\\n" && npm test',            // `\\` is a backslash: the newline is one of the quoted text
    'npm test && \\\n echo ok',
    'npm test &&\n\\\n echo ok',               // ... nor does one that begins a line
    'cd sub &&\nnpm test',                     // a newline behind an operator is no continuation
    'echo a | sort | uniq && npm test',       // two `|` around a command are a pipeline
    'echo y | npm test',                      // a pipeline with no `||` ahead of it
    'cd sub && echo y | npm test',
    'cd sub; echo y |& npm test',
    '(true || true) && npm test',
    'true || echo ")" && npm test',
    'true || { echo no; false; } && npm test',
    'true || false && (npm test)',            // the test's own paren is no group behind the `||`
    'true && npm test',
    'cd sub && npm test',
    'false && npm test',
  ]) reliableTest(cmd);
});

test('#181: wrappers ahead of the verification word that are not plain text — not a source of PASS', () => {
  // The classifier ends an assignment at the first blank and bash where its own word ends: bash
  // runs no test in these and exits 0 (run through it, 2026-12-29). The line is one assignment
  // — or an assignment and the `test` builtin, which succeeds on one argument.
  for (const cmd of [
    'MSG="run npm test -q"',
    "MSG='run npm test -q'",
    'MSG="run npm test -q" && echo ok',
    'MSG="run npm test -q" true',             // an assignment for `true`: the adapter gives this one a cwd
    'CI=1\\ npm test --silent',
    'env CI=1\\ npm test --silent',
    'A=\\ npm test -q',
    'CI=1\u00a0npm test --silent',            // a NBSP is no blank to bash
    'CI=1\rnpm test --silent',                // ... nor is a carriage return
    'A=(x npm test -q)',                      // an array
    'A=$(true npm test -q)',
    'A=${x:-a npm test -q}',
    'A="${x:-"a npm test -q"}"',              // the quotes pair off, and the `${` holds the blank
    "A='\"'\"x npm test -q\"",                // a quote inside quotes opens nothing
    'A="a\\" npm test -q"',                   // ... and an escaped one closes nothing
    '(MSG="run npm test -q")',
    "bash -c 'MSG=\"run npm test -q\"'",
    'time MSG="run npm test -q"',
  ]) failOnlyTest(cmd);
  // Whether a blank is one to bash is worked out for plain text only: bash runs the test in
  // these, and the line records no PASS.
  for (const cmd of [
    'A=$(pwd) npm test',
    'A=${B:-x} npm test',
    'A=`pwd` npm test',
    'A=a\\$b npm test',
    'A=$? npm test',
    'A=a$ npm test',                          // outside quotes a `$` is plain only before a name character
    'A={a,b} npm test',
    'A="$@" npm test',                        // an assignment here, but several words behind `env`:
    'env A="$@" npm test',                    // with `set -- x true` that one runs `true`
    'MSG="run npm test -q" && npm test',      // the first segment is the verification of the line, as it was
  ]) failOnlyTest(cmd);
  // `$@` makes several words wherever it stands in a double-quoted piece, not only as `"$@"`
  // (#184; run through bash, 2026-12-30): after `set -- x tr`, `env A="$@ue" npm test` is
  // `env A=x true npm test`, and after `set -- x true`, `env A="x$@" npm test` is
  // `env A=xx true npm test` — both run `true` and exit 0.
  for (const cmd of [
    'env A="$@ue" npm test',
    'set -- x tr && env A="$@ue" npm test',
    'env A="x$@" npm test',
    'set -- x true && env A="x$@" npm test',
    'A="$@x" npm test',                       // an assignment and the test to bash, as `A="$@" npm test` is
    'A="x$@" npm test',
    'A="x$@y" npm test',
  ]) failOnlyTest(cmd);
  // ... nor is a script behind them, or an expansion inside the quotes that holds the blank (bash
  // finds no command of that name in the first three: 127; the fourth is an arithmetic error: 1).
  for (const cmd of [
    'CI=1\\ bash -c "npm test"',
    'A="$(echo"a npm test -q")"',
    'A="`echo"a npm test -q"`"',
    'A="$["x npm test -q"]"',
  ]) failOnlyTest(cmd);
  // Plain: name characters and `=./:@%+,~*?^#-`, a `$` before one (`$name`, `$1`), a closed '…'
  // piece (all of it is letters to bash), and a closed "…" piece that holds no backslash,
  // backtick, `$(` / `${` / `$[` or `$@` — any other `$` in it stays inside the one word.
  for (const cmd of [
    'CI=1 npm test',
    'CI=1 FORCE_COLOR=0 npm test',
    'NODE_ENV="test" npm test',
    "NODE_ENV='test' npm test",
    'NODE_OPTIONS="--max-old-space-size=4096" npm test',
    'PATH="$PWD/node_modules/.bin:$PATH" npm test',
    'PATH=$PWD/bin:$PATH npm test',
    'A="$?" npm test',
    'A="$*" B="$#" C="$$" npm test',
    'A="a$,b" npm test',
    "A='$(pwd)`pwd`${x}' npm test",           // letters, in single quotes
    'DATABASE_URL=postgres://u:p@localhost:5432/db npm test',
    'DEBUG=app:* COLOR=#fff npm test',
    'A="it\'s" npm test',
    "A='a\\b' npm test",                       // a backslash in single quotes is a letter
    "A='x B=y' npm test",                     // a blank inside closed quotes: one assignment to bash, two here
    'A="x B=y" C=1 npm test',
    'env CI=1 TZ="UTC" npm test',
    'time npm test',
    'sudo npm test',
    'CI=1 npx jest',
    '(CI="1" npm test)',
    'CI=1 bash -c "npm test"',
    'CI=1\nnpm test',                         // an assignment on a line of its own
    'CI=1\tnpm test',
  ]) reliableTest(cmd);
});

test('#181: the letters `exit` / `return` / `exec` in a segment before the verification — not a source of PASS', () => {
  // bash ends the shell with status 0 before the test in each of these (run through it) ...
  for (const cmd of [
    'exit 0 && npm test',
    'exit 0; npm test',
    'exit; npm test',                         // no argument: the status of the last command
    'true && exit; npm test',
    'exit 256; npm test',                     // the status is taken modulo 256
    'exit $?; npm test',
    'exit "0"; npm test',
    'true; exit 1>&2; npm test',              // `1>&2` is a redirection: the status is the last command's
    'exit $(echo 0 || true); npm test',
    'exit$(true) 0; npm test',
    'exit"" 0; npm test',
    'exit>out.log; npm test',
    'CI=1 exit 0; npm test',
    'cd nosuch || exit 0; npm test',
    'exit 0 && bash -c "npm test"',
    'bash -c "exit 0 && npm test"',
    "bash -c 'A=\" x \" exit 0 && npm test'",
    'sh -c "return 0; npm test"',             // dash ends the script without a word
    '(exit 0 && npm test && true)',
    '( ( ( ( ( ( ( exit 0 && npm test && true ) ) ) ) ) ) )',
    'exit -256; npm test',
    // Where the letters stand is not looked at: behind a redirection, an assignment, `time` ...
    '2>/dev/null exit 0 && npm test',
    '>/dev/null exit 0 && npm test',
    'A="x y" exit 0 && npm test',
    'A=x\\ y exit 0 && npm test',
    'A=1 B=2 2>&1 exit 0; npm test',
    'A=1> /dev/null exit 0 && npm test',      // (review r4: the assignment ends at the `>`)
    'A=a\u00a0b exit 0 && npm test',          // (review r4: a NBSP is no blank to bash)
    'time -p exit 0 && npm test',
    'time -p> /dev/null exit 0 && npm test',
    'time>/dev/null exit 0 && npm test',
    'A=$(echo x y) exit 0; npm test',
    'A=`echo x y` exit 0; npm test',
    'A=${X:-a b} exit 0 && npm test',
    'A=$[ a[1] + 2 ] exit 0 && npm test',
    'A="' + '$('.repeat(20000) + 'x' + ')'.repeat(20000) + '" exit 0 && npm test',
    '2>$(printf /dev/null) exit 0 && npm test',
    'exit "$(printf 0 ")")" && npm test',
    'A="$(echo " docker ")" exit 0 && npm test',
    // ... in a group, a branch, a loop, a `case` arm, a function, behind a builtin that runs it ...
    '{ exit 0; }; npm test',
    'if true; then exit 0; fi; npm test',
    'if false; then :; else exit 0; fi; npm test',
    'while true; do exit 0; done; npm test',
    '! exit 0; npm test',
    'case x in x) exit 0;; esac; npm test',
    'case x in a|x ) exit 0;; esac; npm test',
    'command exit 0; npm test',
    'builtin exit 0; npm test',
    'eval exit 0; npm test',
    'jobs -x exit 0 && npm test',
    'history -s exit 0 && fc -s exit && npm test',
    'f() { exit 0; }; f; npm test',
    'f() { "$@"; }; f exit 0; npm test',
    'cd sub && exit; npm test',               // no argument, and not right after a `||`
    'cd sub || echo no; exit; npm test',
    // ... behind an expansion that leaves nothing, or in quotes that bash removes ...
    '$EMPTY exit 0 && npm test',
    '$(true) exit 0 && npm test',
    '$1exit 0 && npm test',                   // a digit ends the name: `$1`, then `exit`
    '$@exit 0 && npm test',
    '"exit" 0; npm test',
    "'exit' 0; npm test",
    '\\exit 0; npm test',
    'eval "exit 0"; npm test',
    "trap 'exit 0' EXIT; npm test",           // bash runs the test, and the trap turns its failure into 0
    '{exit,0}; npm test',
    // ... and across a line continuation.
    'true && \\\n  exit 0 && npm test',
    'exit\\\n 0 && npm test',
    'ex\\\nit 0 && npm test',                 // inside the word: bash joins it
    '2>/dev/\\\nnull exit 0 && npm test',
    // The drops of #176 hide nothing: bash runs the `exit 0` that the scanner takes for the text
    // of a comment (a `#` inside a construct it does not model).
    'echo "$(echo " # ")" && exit 0 \\\n; npm test',
    '(( 1 # )) ; exit 0 \\\n; npm test',
    'true # x\\\nexit 0 && npm test',         // a comment takes no line continuation
    "A=$'\\'' # 'x\\\nexit 0 && npm test",    // ... whatever the scanner makes of the `#`
    // ... nor does the split: `&\⏎>` is `&>` to bash, and `exit` / `exec` keep the words behind it
    // (review r5).
    'false || exit &\\\n>/dev/null 0 && npm test',
    'cd nosuch || exit &\\\n>/dev/null 0; npm test',
  ]) failOnlyTest(cmd);
  // ... and bash runs the test in each of these, or fails the line: the letters are an argument,
  // a string, a comment, a program of their own, or end a subshell only. The text does not tell
  // them apart (user decision 2026-12-28), so the line records no PASS; the bare test does.
  for (const cmd of [
    'echo exit 0; npm test',
    'echo "exit code" && npm test',
    'echo $(date) exit 0; npm test',
    'git commit -m exit && npm test',
    'git diff --exit-code && npm test',
    'grep -rn "return null" src; npm test',
    'if grep -q exit log.txt; then echo found; fi && npm test',
    'env exit 0; npm test',
    'nice exit 0; npm test',
    './exit 0; npm test',
    'bash -c "exit 0"; npm test',
    '(exit 0); npm test',
    '(true && exit 0) && npm test',
    'x=$(exit 0); npm test',
    'echo $(exit 0) && npm test',
    'exit 0 | cat; npm test',
    'if false; then exit 0; fi; npm test',
    'true || exit 0; npm test',
    '[ -d sub ] || { echo skip; exit 0; }; npm test',
    'return 0; npm test',                     // bash complains and runs the test; dash ends the script
    'echo start # exit note\ncd . && npm test',   // in a comment
    'cat <<EOF\nexit 0\nEOF\ntrue && npm test',   // in a heredoc body
    // Nor is a segment passed that is not, as a whole, one of the three commands.
    'exit 1 2; npm test',
    'exit 1x; npm test',
    'exit +1; npm test',
    'exit -1; npm test',                      // 255
    'exit 0001; npm test',                    // 1 — a status is read only as bash prints one
    'exit 1234567890; npm test',
    'exit 1 >&2; npm test',
    '(exit 1); npm test',
    'cd sub ||\nexit 1; npm test',            // a newline at the edge of the segment
    'cd sub || exit 1\n; npm test',
    'cd sub ||\nexit; npm test',
    'cd sub || exit\n; npm test',
    'cd sub || if true; then exit; fi; npm test',
    'cd sub || ( exit ); npm test',
    'cd sub || exit $?; npm test',
    'cd sub || 2>/dev/null exit; npm test',
  ]) failOnlyTest(cmd);
  // A segment that is, as a whole, a command that cannot end the shell with status 0 is passed —
  // a literal status that is not 0, no argument right after a `||`, behind `{` / `then` / `else`
  // / `do` too — and letters with a name character glued to them are another word.
  for (const cmd of [
    'exit 1; npm test',
    'exit 1 && npm test',
    'exit 1000; npm test',                    // 232
    'exit 255\t; npm test',
    'cd sub || exit 1; npm test',
    'cd sub || return 1; npm test',
    'cd sub || exit; npm test',               // right after `||`: the failed command's status
    'cd sub || return; npm test',
    'cd sub || { exit; }; npm test',
    'cd sub || { exit 1; }; npm test',
    'cd sub || { echo no; exit 1; }; npm test',
    'cd sub || { echo "no sub" >&2; exit 1; }; npm test',
    'if ! command -v npm >/dev/null; then exit 1; fi; npm test',
    'if [ -d sub ]; then :; else exit 2; fi; npm test',
    'for d in a b; do exit 3; done; npm test',
    'echo "$(echo ")")" || exit 1; npm test',
    'echo "a\\"b" || exit 1; npm test',
    'cd sub || exit 1; npm test # exit on failure',   // a comment behind the test is not ahead of it
    'npm test # exit code matters',
    'exit0; npm test',
    'exit_code=0; npm test',
    'my_exit 0; npm test',
    'exiting; npm test',
    'EXIT=0; npm test',
    'returns; npm test',
    'npm test && exit 0',
  ]) reliableTest(cmd);
});

test('#181: `exec` with a command replaces the shell before the verification — not a source of PASS', () => {
  for (const cmd of [
    'exec true; npm test',
    'exec true && npm test',
    'exec -a name true; npm test',
    'exec true >out.log; npm test',
    'exec >out.log true; npm test',
    'exec 2>&1 true; npm test',
    'cd nosuch || exec true; npm test',
    'FOO=1 exec true; npm test',
    'bash -c "exec true; npm test"',
    'sh -c "exec true; npm test"',
    '(exec true && npm test && true)',
    '{ exec true; }; npm test',
    'if true; then exec true; fi; npm test',
    '>out exec /bin/true; npm test',
    'exec echo ")"; npm test',
    'case x in x) exec true;; esac; npm test',
    'command exec true; npm test',
    'time -p exec true; npm test',
    '"exec" true; npm test',
    'exec >/dev/null &\\\n>/dev/null true && npm test',   // `&>` to bash: `exec … true` (review r5)
  ]) failOnlyTest(cmd);
  // bash runs the test in these: the letters are an argument or a program of their own, or the
  // redirections are not ones in plain letters. Not told apart: no PASS from the line.
  for (const cmd of [
    'docker exec c ls && npm test',
    'docker exec "$(docker ps -q)" ls && npm test',
    'FOO=1 docker exec c ls && npm test',
    'if docker exec c ls; then echo up; fi && npm test',
    'kubectl exec pod -- ls; npm test',
    "find . -name '*.tmp' -exec rm {} + && npm test",
    'git --exec-path && npm test',
    'npm exec true; npm test',
    'env exec true; npm test',
    'bash -c "exec true"; npm test',
    'exec; npm test',
    'exec>out.log; npm test',
    'exec 3<<<x; npm test',
    'exec > "out file.log"; npm test',
    'exec >"$LOG" 2>&1; npm test',
    'exec >out\\ file.log; npm test',
    'exec >$(echo out.log); npm test',
    'exec > >(cat) 2>&1; npm test',
    'exec >out.log\\\n 2>&1; npm test',
    'exec >out.log 2>&1\n; npm test',
    'exec 3<&-; npm test',                    // (the split takes the `&` of `<&` for an operator)
    'exec 3&>out.log; npm test',              // `&>` takes no fd: bash looks for a program named `3`
    'exec {fd}&>>out.log; npm test',
    'exec {0}>out.log; npm test',             // a name for an fd is a NAME: bash looks for a program named `{0}` (review r6)
    'exec {10}>out.log && npm test',
    'exec {1fd}>out.log; npm test',
  ]) failOnlyTest(cmd);
  // With redirections only — in plain letters, the whole of the segment — `exec` rewires the
  // shell and stays: the test runs.
  for (const cmd of [
    'exec >out.log 2>&1; npm test',
    'exec > out.log 2>&1; npm test',
    'exec 2>/dev/null && npm test',
    'exec 3>&1 4>&2; npm test',
    'exec 3<in.txt; npm test',
    'exec 3>&-; npm test',
    'exec &>out.log; npm test',
    'exec &>>out.log; npm test',
    'exec >>out.log; npm test',
    'exec >&2; npm test',
    'exec 3<>in.txt; npm test',
    'exec {fd}>out.log; npm test',
    'exec {_fd1}>out.log; npm test',
    '{ exec 2>&1; }; npm test',
    'if true; then exec >out.log; fi; npm test',
    'execute true; npm test',
    'my-executor; npm test',
  ]) reliableTest(cmd);
});

// --- #48-3: project registry docs/harness/verify-commands.json (literal leading-token prefixes)
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skipUnless, mkfifoSync } from './helpers/capabilities.mjs';

function withRegistry(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'bp-registry-'));
  mkdirSync(join(dir, 'docs', 'harness'), { recursive: true });
  if (content !== null) writeFileSync(join(dir, 'docs', 'harness', 'verify-commands.json'), content);
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('registry: a registered prefix classifies on a token boundary, before the built-ins', () => {
  withRegistry(JSON.stringify({ test: ['bash bpy/bench/run.sh', 'make test'] }), (dir) => {
    assert.deepEqual(classifyVerification('bash bpy/bench/run.sh', dir), { isVerification: true, type: 'test', passReliable: true });
    assert.deepEqual(classifyVerification('bash bpy/bench/run.sh --scene mug', dir), { isVerification: true, type: 'test', passReliable: true });
    assert.equal(classifyVerification('bash bpy/bench/run.shx', dir).isVerification, false, 'no substring match');
    assert.equal(classifyVerification('bash bpy/bench/run.sh | tail', dir).passReliable, false, 'operators still govern reliability');
    assert.equal(classifyVerification('CI=1 bash bpy/bench/run.sh && echo ok', dir).passReliable, true, 'unwrap + && still apply');
    assert.equal(classifyVerification('make test', dir).type, 'test', 'project registration wins over the built-in table (make -> build)');
    assert.equal(classifyVerification('bash bpy/bench/run.sh\u00a0copy', dir).isVerification, false, 'NBSP is part of the word to bash, not a boundary');
    assert.equal(classifyVerification('bash bpy/bench/run.sh\u00a0', dir).isVerification, false, 'a trailing NBSP names a different file — not trimmed away');
    assert.equal(classifyVerification('bash -c "bash bpy/bench/run.sh"', dir).type, 'test', 'bash -c recursion carries the registry');
  });
});

test('#181: a redirection glued to a registered prefix ends the word too — seen, but not a source of PASS', () => {
  withRegistry(JSON.stringify({ test: ['bash bpy/bench/run.sh'] }), (dir) => {
    for (const cmd of ['bash bpy/bench/run.sh>out.log', 'bash bpy/bench/run.sh&>out.log', 'bash bpy/bench/run.sh<in.txt']) {
      assert.deepEqual(classifyVerification(cmd, dir), { isVerification: true, type: 'test', passReliable: false }, cmd);
    }
    assert.equal(classifyVerification('bash bpy/bench/run.sh2>err.log', dir).isVerification, false, 'run.sh2 is another file');
    assert.equal(classifyVerification('bash bpy/bench/run.sh<(true)', dir).isVerification, false, 'a process substitution is part of the word');
    assert.equal(classifyVerification('bash bpy/bench/run.sh > out.log', dir).passReliable, true, 'spaced: as before');
  });
  // A registration that spells the redirection out is still matched whole, as it was.
  withRegistry(JSON.stringify({ test: ['bash bpy/bench/run.sh', 'bash bpy/bench/run.sh>out.log'] }), (dir) => {
    assert.deepEqual(classifyVerification('bash bpy/bench/run.sh>out.log --fast', dir), { isVerification: true, type: 'test', passReliable: true });
  });
});

test('registry: unregistered commands and a missing/invalid file fall back to the built-ins only', () => {
  withRegistry(null, (dir) => {
    assert.equal(classifyVerification('bash bpy/bench/run.sh', dir).isVerification, false);
    assert.equal(classifyVerification('npm test', dir).type, 'test');
  });
  for (const bad of ['{not json', '[]', '"str"', JSON.stringify({ test: 'bash x' }), JSON.stringify({ test: [1, '', '  ', null] }), JSON.stringify({ deploy: ['bash x'] })]) {
    withRegistry(bad, (dir) => {
      assert.equal(classifyVerification('bash x', dir).isVerification, false, bad);
      assert.equal(classifyVerification('npm test', dir).type, 'test', bad);
    });
  }
  assert.equal(classifyVerification('bash bpy/bench/run.sh').isVerification, false, 'no cwd -> built-ins only');
});

test('registry: launcher-only prefixes (bare, path-qualified, cased, launcher + option) are rejected; a concrete runner token is required', () => {
  withRegistry(JSON.stringify({ test: ['bash', ' node ', 'git', 'npm', '/usr/bin/bash', './node', 'Bash', 'node -e', 'bash -c', 'python3 -m', 'sudo env node', 'npm run', 'pnpm exec', '.', 'source', 'command', 'builtin', 'node --input-type module', 'bash --rcfile /dev/null', 'git -C /tmp', 'npm --prefix web run', 'npm run-script', 'pnpm dlx', 'bun x', 'npm --prefix "web app" run', 'python3.12', '/usr/bin/python3.12 -m', 'bash +e', 'bash +o pipefail', 'my-bench', 'node bench.mjs', 'npm run bench', 'python3 -m tests.bench', 'node --experimental-strip-types bench/run.ts'] }), (dir) => {
    for (const cmd of ['bash harmless.sh', 'node harmless.mjs', 'git --version', 'npm --version', '/usr/bin/bash --version', './node --version', 'Bash --version', 'node -e "1"', 'bash -c true', 'python3 -m platform', 'sudo env node x.js', 'npm run', 'npm run format', 'pnpm exec prettier', '. ./setup.sh', 'source env.sh', 'command true', 'builtin true', 'node --input-type module -e 0', 'bash --rcfile /dev/null -c true', 'git -C /tmp --version', 'npm --prefix web run', 'npm run-script format', 'pnpm dlx prettier', 'bun x prettier', 'npm --prefix "web app" run', 'python3.12 --version', '/usr/bin/python3.12 -m platform', 'bash +e -c true', 'bash +o pipefail -c true']) {
      assert.equal(classifyVerification(cmd, dir).isVerification, false, cmd);
    }
    assert.equal(classifyVerification('my-bench --quick', dir).type, 'test');
    assert.equal(classifyVerification('node bench.mjs', dir).type, 'test');
    assert.equal(classifyVerification('npm run bench', dir).type, 'test', 'a named script is concrete');
    assert.equal(classifyVerification('python3 -m tests.bench -q', dir).type, 'test', 'a dotted module after -m is a runner');
    assert.equal(classifyVerification('node --experimental-strip-types bench/run.ts', dir).type, 'test', 'a path after an option is a runner');
  });
});

test('registry: JSON arriving through a FIFO at the registry path is ignored (not a regular file)', { skip: skipUnless('fifo') }, () => {
  // A FIFO WITH a writer delivers valid JSON to a non-blocking reader; the content stays out
  // twice over — isFile() rejects it, and the fstat-sized read of a FIFO (size 0) reads nothing.
  const fdir = mkdtempSync(join(tmpdir(), 'bp-registry-'));
  let writer;
  try {
    mkdirSync(join(fdir, 'docs', 'harness'), { recursive: true });
    const fifo = join(fdir, 'docs', 'harness', 'verify-commands.json');
    mkfifoSync(fifo);
    writer = spawn('sh', ['-c', 'printf \'%s\' \'{"test":["my-bench"]}\' > "$1"', 'sh', fifo], { stdio: 'ignore' });
    const until = Date.now() + 1500;
    let seen = false;
    while (Date.now() < until && !seen) { seen = classifyVerification('my-bench', fdir).isVerification; if (!seen) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
    assert.equal(seen, false, 'JSON arriving through a FIFO must be ignored (not a regular file)');
  } finally { writer?.kill('SIGKILL'); rmSync(fdir, { recursive: true, force: true }); }
});

test('registry: a symlink to a regular file at the registry path is honored', { skip: skipUnless('symlink') }, () => {
  withRegistry(null, (dir) => {
    writeFileSync(join(dir, 'registry.json'), JSON.stringify({ test: ['my-bench'] }));
    symlinkSync(join(dir, 'registry.json'), join(dir, 'docs', 'harness', 'verify-commands.json'));
    assert.equal(classifyVerification('my-bench', dir).type, 'test', 'symlink to a regular file is honored');
  });
});

test('registry: a writer-less FIFO at the registry path never hangs the classifier — built-ins still apply', { skip: skipUnless('fifo') }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bp-registry-'));
  try {
    mkdirSync(join(dir, 'docs', 'harness'), { recursive: true });
    mkfifoSync(join(dir, 'docs', 'harness', 'verify-commands.json'));
    const started = Date.now();
    assert.equal(classifyVerification('npm test', dir).type, 'test');
    assert.equal(classifyVerification('bash x', dir).isVerification, false);
    assert.ok(Date.now() - started < 1000, 'a writer-less FIFO must not block');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('registry: a directory at the registry path is ignored — built-ins still apply', () => {
  withRegistry(null, (dir) => {
    mkdirSync(join(dir, 'docs', 'harness', 'verify-commands.json'));
    assert.equal(classifyVerification('npm test', dir).type, 'test');
  });
});

test('registry: a registered prefix ending in NBSP is NOT normalized away — it names a different file than the plain one', () => {
  withRegistry(JSON.stringify({ test: ['my-bench\u00a0'] }), (dir) => {
    assert.equal(classifyVerification('my-bench', dir).isVerification, false, 'plain command must not match the NBSP-suffixed registration');
    assert.equal(classifyVerification('my-bench\u00a0 --quick', dir).type, 'test');
  });
});

test('registry: entries are validated one by one — an invalid sibling kind does not disable the valid ones', () => {
  withRegistry(JSON.stringify({ test: ['bash bpy/bench/run.sh'], lint: 'eslint' }), (dir) => {
    assert.equal(classifyVerification('bash bpy/bench/run.sh', dir).type, 'test');
  });
});
