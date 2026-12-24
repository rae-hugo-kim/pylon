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
    'bash -c "true" "x; npm test # || true"',                // a second word after the payload: not the script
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
