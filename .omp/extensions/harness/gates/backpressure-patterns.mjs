#!/usr/bin/env node
// backpressure-patterns.mjs - shared build/test/lint command detection.
// Not a hook itself — imported by backpressure-tracker (PostToolUse) and
// backpressure-failure-tracker (PostToolUseFailure) so both classify a
// command identically.
//
// classifyVerification(command, cwd?) -> { isVerification, type, passReliable }
//
// Project registry (#48-3): `<cwd>/docs/harness/verify-commands.json` adds LITERAL leading-
// token prefixes per kind — `{"test": ["bash bpy/bench/run.sh"], "lint": [...], "build": [...]}`
// — for verification commands the built-in table cannot know (a bench runner, a repo script).
// A registered prefix matches the unwrapped segment on a token boundary, exactly like the
// built-ins (no regex, no substring: `bash bpy/bench/run.sh --quick` matches, `bash
// bpy/bench/run.shx` does not) and is consulted BEFORE the built-ins so a project can name
// `make test` a test. The file is optional; a missing/unreadable/malformed file or a
// non-string entry contributes nothing (fail open to the defaults, never a crash). Without a
// cwd only the built-ins apply.
//
// The command is split into top-level shell segments by a QUOTE-AWARE scanner
// (splitTopLevel): operators && || ; | & inside single/double quotes or after a
// backslash are NOT treated as delimiters. Each segment is trimmed and unwrapped
// of VAR=val / env / time / sudo / nice / npx / a leading (subshell), then
// matched on its LEADING TOKEN at a token boundary — never a raw substring.
// `bash -c "<inner>"` / `sh -c "<inner>"` is classified by RECURSING on <inner>
// so the inner command's own operators count toward reliability too. So
// `echo "x; npm test && ok"`, `grep "npm test" f`, `npx tsc-alias`,
// `make-release.sh` do NOT match, while `npm test`, `npm t`,
// `CI=1 pnpm test:unit`, `time ./gradlew test`, `python -m pytest`,
// `cd x && npm run build`, and `bash -c "npm test"` do.
//
// Text bash does not execute is not read as commands (#176): a COMMENT — a `#` that begins a
// word, outside quotes, to the end of its line — and the BODY OF A HEREDOC (`<<WORD`,
// `<<-WORD`, quoted delimiters; up to the delimiter line, or to the end when there is none).
// Both are dropped before the split, so `echo ready # note; npm test` and
// `cat <<EOF⏎foo; npm test⏎EOF` are no verification, and `npm test # run the suite` is the
// reliable test it was. A drop that would leave a segment EMPTY leaves an inert `#` instead, so that it
// never promotes the NEXT line to a segment's leading command: a newline is not a separator
// to this classifier, and that is as it was (`# note⏎npm test` read "no verification" before
// and still does). One heredoc IS executed — the one a shell reads (`bash <<EOF`,
// `sh -s <<EOF`, `cat <<EOF | bash`): its body is classified like a `bash -c` payload, but
// never as passReliable (it can record a FAIL, not a PASS — what the exit of a multi-line
// script says about the verification inside it is not modelled).
//
// This is not a shell parser, so the drops decide WHICH verification is seen and never that a
// PASS may be recorded: a command holding a `#` or a `<<` is read a SECOND time, exactly as it
// was read before #176, and is passReliable only when BOTH readings say so — no command is
// passReliable that was not before. And where the scanner cannot tell it does not guess: when
// the command — at any depth — holds a construct it does not model (a substitution or
// expansion `$(…)` / backticks / `${…}` / `$[…]` / `$'…'` / `$"…"`, a paren or bracket glued
// to a word `f()` / `a=(…)` / `<(…)` / `((…))` / `a[…]`, `[[ … ]]`, a `<<` it cannot follow,
// a `bash -c` payload or fed heredoc body the outer shell rewrites first, nesting past
// MAX_DEPTH), it is a verification when EITHER reading sees one (no FAIL is lost). A heredoc
// whose delimiter cannot be taken apart hides a body of unknown extent: such a command is
// never passReliable.
//
// What bash runs decides what is read (#181). The script of `bash -c` is the FIRST word after
// `-c`: the words after it are `$0` and its arguments, which bash does not execute, so the
// success of `bash -c "true" "x; npm test"` is no PASS. That word is read where it is ONE
// plainly quoted piece — '…', or "…" without a backslash, a backtick, a `$(` / `${` / `$[` or a
// `$@` (the one expansion that makes several words inside the quotes) — and no script is read
// out of any other: its quoting is not taken apart. A verification word also ends at a
// redirection glued to it: `npm test>out.log`, `npm test&>log` and `npm test<in` run the test
// (`npm test2>log` runs `npm test2` — a digit is an fd only as a word of its own — and
// `npm test<(true)` runs `npm test/dev/fd/63`: a process substitution is no redirection, the
// word goes on through it). This reading is laid OVER the reading as it was before #181 and
// never against it (see classifyVerification): a command that was a verification still is one
// — no FAIL is lost, whatever a script does with its arguments
// (`bash -c 'exec "$@"' -- bash -c 'true; npm test'`) — and only a command that could PASS
// before can PASS — no command is passReliable that was not before. What is read only since
// #181 (a word that a glued redirection ends, a script in a segment that was read as no script
// before) records a FAIL and never a PASS.
//
// passReliable: whether a *success* should be trusted as a passing verification.
// PostToolUse fires when the OVERALL shell exit is 0, which does NOT imply the
// verification command itself passed when its exit is swallowed downstream:
//   `npm test || true`   (|| swallows failure)
//   `npm test; echo ok`  (;  overall exit is the last command's)
//   `npm test | tee log` (|  pipeline-HEAD exit discarded, no pipefail)
//   `npm test &`         (&  backgrounded; shell returns 0 immediately)
// and the same operators nested inside `bash -c "..."`. passReliable is true
// only when every operator after the matched segment (at every recursion level)
// is `&&`. Otherwise the success tracker must NOT record PASS (leaving status
// unverified is fail-safe). Not handled (treated as unreliable / fail-safe):
// `set -o pipefail`, command substitution, and recursion past MAX_DEPTH.
//
// Nor does an exit of 0 imply that the verification RAN (#181). The classifier cannot know how
// the command before it ends, and it does not parse the shell: the text of the line decides,
// and a line of one of these four shapes is not passReliable:
//   `true || npm test`      (the operator RIGHT BEFORE the verification is `||`: skipped
//                            whenever what precedes it succeeds; `false || npm test` too, by
//                            the shape. `&&` and `||` group from the left, so a `||` further
//                            left — `cd sub || exit 1; npm test`, `a || b && npm test` —
//                            cannot skip it while the line succeeds. Unless it is before a
//                            pipeline or a group that holds the verification. Where a pipeline
//                            begins and which paren closes where is not worked out — an
//                            operator inside `{ …; }`, `[[ … ]]` or a substitution is one to the
//                            split — so with a `|` right before the verification
//                            (`true || { a; } | npm test`), or a `(` anywhere between a `||`
//                            and the verification, the line is not passReliable either.)
//   `CI=1\⏎npm test`        (a line continuation that does not follow a space or a tab,
//                            anywhere in the command: bash removes it BEFORE it reads words
//                            and operators, so what stands around it is ONE token — `|\⏎|` is
//                            `||`, `|\⏎&` is `|&`, `ex\⏎it` is `exit`, and `CI=1\⏎npm` is an
//                            assignment: the command is the `test` builtin — while the split
//                            and the tables read it in place, as two. What it joins is not
//                            looked at, nor whether it is quoted: `echo a\⏎ && npm test` and
//                            `npm test &&\⏎ echo ok` are not passReliable either. Behind a
//                            space or a tab (`&& \⏎`, `npm test \⏎ -q`) it joins nothing,
//                            and behind a backslash of its own (`\\⏎`) it is none.)
//   `MSG="run npm test -q"` (what is peeled off ahead of the verification word — assignments,
//                            `env`, `time`, `sudo`, … — is not plain text: the blank that
//                            ends an assignment for the classifier may be part of its value
//                            for bash, which then runs no test. The line above is an
//                            assignment and nothing else, `CI=1\ npm test --silent` is the
//                            `test` builtin. Plain: ASCII letters, digits, `_=./:@%+,~*?^#-`,
//                            a `$` before a letter, a digit or `_` (`$name`, `$1`), spaces,
//                            tabs, newlines, a closed '…' piece (all of it is letters to
//                            bash) and a closed "…" piece that holds no backslash, backtick,
//                            `$(` / `${` / `$[` or `$@`: `NODE_ENV="test" npm test` and
//                            `A="$?" npm test` are, and `A=$(pwd) npm test` and
//                            `A=한글 npm test` (a letter that is not ASCII) are not.)
//   `exit 0 && npm test`    (a segment ahead of it holds the letters `exit`, `return` or
//                            `exec`: the shell may end there, or be replaced. Where the
//                            letters stand is not looked at — a command, an argument, a
//                            quoted string: `docker exec c ls && npm test` and
//                            `echo "exit code" && npm test` are not passReliable either.)
// A segment that holds those letters is passed only when ALL of it is one of three commands
// that cannot end the shell with status 0 — `exit N` / `return N` with a literal N that is not
// 0 (mod 256), `exit` / `return` alone right after a `||` (its status is the failed command's),
// `exec` with redirections only (the shell stays) — also behind `{`, `then`, `else`, `do`:
// `cd sub || exit 1; npm test`, `cd sub || { echo no; exit 1; }; npm test`,
// `if ! command -v npm; then exit 1; fi; npm test`, `exec >out.log 2>&1; npm test`.
// The letters count where no name character is glued to them (`exit_code=1` and `executor`
// hold none; `$1exit` does — a digit ends no name). A spelling that does not put them side by
// side (`e\xit`, `ex''it`, `$(printf ex)it`, a variable, a sourced file) is not seen.
// The `||` and the letters count in the command with the drops of #176 and without them — in
// what the scanner takes for a comment or a heredoc body too — and the continuation in the
// command as it is written: the drops decide which verification is seen, never that a PASS
// may be recorded.
//
// Failure capture is intentionally LIBERAL (isVerification alone): for a chained
// `npm test && deploy` that fails, the failure may be `deploy`, not the test —
// recording FAIL over-blocks, which is fail-safe (operator re-runs a clean
// verification), so we accept that misattribution rather than miss a real failure.

import { openSync, fstatSync, readSync, closeSync, constants } from 'fs';
import { join } from 'path';

const MAX_DEPTH = 5;

const VERIFY_KINDS = ['test', 'lint', 'build'];
const MAX_PROJECT_PREFIX = 200;
const MAX_REGISTRY_BYTES = 64 * 1024;
// A prefix made only of launchers / package managers / VCS and options would bless EVERY
// command run through it (`{"test":["bash"]}`, `["/usr/bin/bash"]`, `["node -e"]` → anything =
// PASS). A registration must carry a concrete runner token (`bash bpy/bench/run.sh`,
// `node bench.mjs`, `my-bench`); launchers are recognized by basename, case-insensitively.
const GENERIC_LAUNCHERS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'node', 'deno', 'bun', 'python', 'python3', 'ruby',
  'perl', 'php', 'java', 'git', 'npm', 'pnpm', 'yarn', 'npx', 'pipx', 'uv', 'uvx', 'poetry', 'make', 'cargo', 'go', 'mvn',
  'gradle', 'docker', 'podman', 'env', 'sudo', 'time', 'xargs', 'exec', 'eval', 'source', '.', 'command', 'builtin',
  // launch-mode SUBCOMMANDS of the package managers: `npm run` / `pnpm exec` / `npx`-style words name no script either
  'run', 'run-script', 'x', 'dlx']);

// Bounded, FIFO-safe read: O_NONBLOCK makes a writer-less FIFO fail instead of hang (the
// tracker would otherwise time out and record nothing — a stale PASS would survive a real
// failure), fstat rejects anything that is not a regular file, the size cap bounds the read.
function readRegistry(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_REGISTRY_BYTES) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    return buf.toString('utf-8', 0, off);
  } catch { return null; }
  finally { if (fd !== undefined) try { closeSync(fd); } catch { /* nothing to release */ } }
}

// [[type, prefix]] from docs/harness/verify-commands.json; [] without a cwd or on any problem.
// Entries are validated one by one (an invalid entry or kind is skipped, the rest still apply).
function projectPatterns(cwd) {
  if (!cwd) return [];
  const raw = readRegistry(join(cwd, 'docs', 'harness', 'verify-commands.json'));
  if (raw === null) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const out = [];
  for (const type of VERIFY_KINDS) {
    if (!Array.isArray(parsed[type])) continue;
    for (const p of parsed[type]) {
      if (typeof p !== 'string') continue;
      // ASCII trim only: JS trim() would strip a NBSP that bash treats as part of the word.
      const prefix = p.replace(/^[ \t]+|[ \t]+$/g, '');
      if (!prefix || prefix.length > MAX_PROJECT_PREFIX || /[\n\r]/.test(prefix)) continue;
      // A registration must name a CONCRETE runner: at least one token that is neither a generic
      // launcher / launch-mode word (by basename, case-insensitive — `/usr/bin/bash`, `./node`,
      // `Bash`, `npm run`, `.`, `command`) nor an option or an option's bare value (`node -e`,
      // `bash -c`, `python3 -m`, `node --input-type module` are launch modes, not runners).
      // No quotes in a registration: the prefix is matched literally against the command text, and
      // a quoted argument with spaces would also defeat the token analysis below.
      if (/["'`]/.test(prefix)) continue;
      const toks = prefix.split(/[ \t]+/);
      // Launchers by basename, case-insensitive, version-qualified interpreters included
      // (`python3.12`, `/usr/bin/python3.12`, `node22`, `ruby3.3`).
      const isLauncher = (t) => {
        const base = t.slice(t.lastIndexOf('/') + 1).toLowerCase();
        return GENERIC_LAUNCHERS.has(base) || /^(python|node|ruby|perl|php|bash|sh|zsh|pypy)[\d.]*$/.test(base);
      };
      const isOption = (t) => t.startsWith('-') || t.startsWith('+');
      // A token right after an option is (usually) that option's VALUE (`node --input-type module`,
      // `git -C /tmp`, `bash --rcfile x`): it counts as the runner only when it looks like a
      // script file or a dotted module (`bench/run.ts`, `tests.bench`), never a bare word or dir.
      const scriptLike = (t) => /\.(sh|bash|zsh|mjs|cjs|js|ts|mts|cts|py|rb|pl|php|jar|exe)$/i.test(t) || /^[\w-]+(\.[\w-]+)+$/.test(t);
      const concrete = toks.some((t, i) => !isOption(t) && !isLauncher(t) && (i === 0 || !isOption(toks[i - 1]) || scriptLike(t)));
      if (!concrete) continue;
      out.push([type, prefix]);
    }
  }
  return out;
}

// A redirection glued to the word that ends at s[at] (#181): `<` and `>` are metacharacters,
// so the word ends there, and so does it at `&>` — but not at `<(` / `>(`: the word goes on
// through a process substitution.
const gluedRedirect = (s, at) => ((s[at] === '<' || s[at] === '>') && s[at + 1] !== '(') || (s[at] === '&' && s[at + 1] === '>');

// Token boundary = ASCII shell whitespace (`[ \t]`) or a glued redirection: a NBSP / U+2003 /
// form feed is part of the word to bash, so `bash bpy/bench/run.sh<NBSP>copy` runs a DIFFERENT script.
const prefixMatches = (s, prefix) =>
  s.startsWith(prefix) && (s.length === prefix.length || s[prefix.length] === ' ' || s[prefix.length] === '\t' || gluedRedirect(s, prefix.length));

const VERIFY = [
  // order matters: lint before build so `tsc --noEmit` labels as lint, not build.
  ['test',  /^(npm (run )?(t|test)|pnpm (run )?test[\w:.-]*|yarn (run )?test[\w:.-]*|jest|vitest|pytest|python3? -m pytest|node --test|cargo test|go test|mvn test|gradle test|(\.\/)?gradlew test|(\.\/)?mvnw test)(?=\s|$|[<>](?!\()|&>)/],
  ['lint',  /^(npm run lint|pnpm (run )?lint[\w:.-]*|yarn (run )?lint[\w:.-]*|eslint|prettier (--check|-c)|tsc --noEmit|cargo clippy|golangci-lint)(?=\s|$|[<>](?!\()|&>)/],
  ['build', /^(npm run build|pnpm (run )?build[\w:.-]*|yarn (run )?build[\w:.-]*|tsc|make|cargo build|go build|mvn compile|gradle build|(\.\/)?gradlew build|(\.\/)?mvnw compile)(?=\s|$|[<>](?!\()|&>)/],
];

// A shell word ends at one of these (bash metacharacters).
const WORD_BREAK = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);

const lineEnd = (cmd, p) => { const nl = cmd.indexOf('\n', p); return nl === -1 ? cmd.length : nl; };

// A substitution or expansion: it has quoting, nesting and `#` / `<<` rules of its own
// (`${x#y}`, `"$(echo "a # b")"`, `$((1<<2))`, `"$[ "x" ]"`, a heredoc that a `$(…)` closes).
const substAt = (c, n) => c === '`' || (c === '$' && (n === '(' || n === '{' || n === '['));

// Whether the unquoted cmd[i] begins something this scanner does not model: a substitution, an
// ANSI-C / locale quote (`$'…'`, `$"…"`), or a bracket or paren glued to what precedes it — a
// subscript (`a[ #x ]=1` and `a[1<<2]=v` are one word), `$[…]`, the second bracket of a
// `[[ … ]]` conditional (its regex operands take `(`, `#`, `<` literally), an array, a
// function, a process substitution, an arithmetic command. (A subshell's paren and the `[`
// command begin a word.)
const opaqueAt = (cmd, i) => {
  const c = cmd[i], n = cmd[i + 1], before = cmd[i - 1];
  if (c === '$' && (n === "'" || n === '"')) return true;
  if (c === '[') return i > 0 && !WORD_BREAK.has(before);
  if (c === '(' && i > 0) return !WORD_BREAK.has(before) || before === '<' || before === '>' || before === '(';
  return substAt(c, n);
};

// The redirection `<<[-]WORD` at cmd[i] -> { delim, dash, literal, end }: the delimiter after
// quote removal, whether `-` strips leading tabs, whether any part of WORD was quoted (bash then
// takes the body literally), and where WORD ends. null when it is not followed: no word, or a
// word this does not take apart (an expansion, an escaped newline, an escape or expansion
// inside double quotes, an unclosed quote, a tab leading the delimiter of a `<<-`).
function heredocOpen(cmd, i) {
  let j = i + 2;
  const dash = cmd[j] === '-';
  if (dash) j++;
  while (cmd[j] === ' ' || cmd[j] === '\t') j++;
  const start = j;
  let delim = '', literal = false;
  while (j < cmd.length && !WORD_BREAK.has(cmd[j])) {
    const c = cmd[j];
    if (c === '$' || c === '`') return null;
    if (c === "'" || c === '"') {
      const close = cmd.indexOf(c, j + 1);
      const quoted = close === -1 ? '\n' : cmd.slice(j + 1, close);
      if (quoted.includes('\n') || (c === '"' && /[\\$`]/.test(quoted))) return null;
      delim += quoted; literal = true; j = close + 1;
    } else if (c === '\\') {
      if (cmd[j + 1] === undefined || cmd[j + 1] === '\n') return null;
      delim += cmd[j + 1]; literal = true; j += 2;
    } else { delim += c; j++; }
  }
  if (j === start || (dash && delim.startsWith('\t'))) return null;
  return { delim, dash, literal, end: j };
}

// Whether the newline at cmd[end] is escaped: an ODD number of backslashes right before it.
const escapedNewline = (cmd, end) => { let n = 0; while (cmd[end - 1 - n] === '\\') n++; return n % 2 === 1; };

// The body of a heredoc whose first line starts at `p` -> { body, next }. It runs up to the
// delimiter line — a line that IS the delimiter, after `<<-` stripped its leading tabs — or,
// when there is none, to the end of the command (bash warns and reads to the end of its input,
// so an indented `EOF` after a plain `<<` ends nothing; inside `$(…)` it stops at the `)`
// instead — a construct the scanner does not model). With an unquoted delimiter a
// backslash-newline joins two lines before the comparison, and `<<-` strips the tabs that
// lead the JOINED line. `next` is where the line after the delimiter line starts.
function heredocBody(cmd, p, { delim, dash, literal }) {
  const strip = (s) => (dash ? s.replace(/^\t+/, '') : s);
  const start = p;
  while (p < cmd.length) {
    let end = lineEnd(cmd, p);
    let line = strip(cmd.slice(p, end));
    while (!literal && end < cmd.length && escapedNewline(cmd, end)) {
      const from = end + 1;
      end = lineEnd(cmd, from);
      // A joined line already longer than the delimiter can never become it: stop building it.
      if (line.length > delim.length + 1) continue;
      line = line.slice(0, -1);
      line += line ? cmd.slice(from, end) : strip(cmd.slice(from, end));
    }
    const next = Math.min(end + 1, cmd.length);
    if (line === delim) return { body: cmd.slice(start, p), next };
    p = next;
  }
  return { body: cmd.slice(start), next: cmd.length };
}

// The newline at cmd[i] ends a line that opened heredocs: their bodies follow, in order. Files
// each body under the segment that opened it and returns where the commands resume.
function dropHeredocs(cmd, i, pending, docs) {
  let p = i + 1;
  for (const doc of pending.splice(0)) {
    const { body, next } = heredocBody(cmd, p, doc);
    (docs[doc.seg] ??= []).push({ body, literal: doc.literal });
    p = next;
  }
  return p;
}

// Quote-aware split into top-level segments + the operators between them.
// Returns { segs, ops, docs } with ops.length === segs.length - 1; ops[i] is the operator
// between segs[i] and segs[i+1] (one of && || ; | &). With `flags` (#176) comment text and
// heredoc bodies are not in the segments, docs[i] holds the heredocs opened in segs[i]
// (absent when it opened none), and the scan raises flags.unsure for what it does not model
// and flags.noPass for a heredoc it cannot follow. With `flags` null the line is split the
// way it was before #176 — the second reading of classifyVerification.
function splitTopLevel(cmd, flags) {
  const segs = [], ops = [], docs = [], pending = [];
  let cur = '', i = 0, q = null; // q = "'" or '"' while inside that quote
  let prevGt = false;            // last emitted char was an UNescaped, UNquoted top-level `>`
  let escEnd = -1, joined = -1;  // end of the last backslash pair / of the last backslash-newline that began a word
  // Whether `cur` holds only blanks so far — tracked incrementally: a segment can be the whole command.
  let seg = -1, seen = 0, solid = false;
  const blank = () => {
    if (seg !== segs.length) { seg = segs.length; seen = 0; solid = false; }
    for (; !solid && seen < cur.length; seen++) solid = !' \t\r\n'.includes(cur[seen]);
    return !solid;
  };
  // bash opens a comment at a `#` that BEGINS a word: at the very start, or right after an
  // unquoted, unescaped metacharacter — looking through backslash-newlines, which join two
  // lines and belong to no word. (`a#b`, `$#`, `\#`, `""#x` and `\ #x` begin none.)
  const beginsWord = (k) => k === 0 || k === joined || (k !== escEnd && WORD_BREAK.has(cmd[k - 1]));
  while (i < cmd.length) {
    const c = cmd[i], n = cmd[i + 1];
    if (q === "'") { cur += c; if (c === "'") q = null; prevGt = false; i++; continue; }
    if (q === '"') {
      if (c === '\\' && n !== undefined) { cur += c + n; prevGt = false; i += 2; continue; }
      if (flags && substAt(c, n)) flags.unsure = true;
      cur += c; if (c === '"') q = null; prevGt = false; i++; continue;
    }
    if (c === "'" || c === '"') { q = c; cur += c; prevGt = false; i++; continue; }
    if (c === '\\' && n !== undefined) {
      if (n === '\n' && beginsWord(i)) joined = i + 2;
      escEnd = i + 2; cur += c + n; prevGt = false; i += 2; continue;
    }
    if (flags) {
      // A comment runs to the end of its line and executes nothing: its text is dropped.
      if (c === '#' && beginsWord(i)) { if (blank()) cur += c; prevGt = false; i = lineEnd(cmd, i); continue; }
      if (c === '<' && n === '<') {
        if (cmd[i + 2] === '<') { cur += '<<<'; prevGt = false; i += 3; continue; } // here-string: no body
        const doc = heredocOpen(cmd, i);
        if (doc) { pending.push({ seg: segs.length, ...doc }); cur += cmd.slice(i, doc.end); prevGt = false; i = doc.end; continue; }
        flags.unsure = flags.noPass = true;
      }
      // The newline that ends a line with heredocs: their bodies are dropped.
      if (c === '\n' && pending.length) { i = dropHeredocs(cmd, i, pending, docs); cur += blank() ? '\n#\n' : '\n'; prevGt = false; continue; }
      if (opaqueAt(cmd, i)) flags.unsure = true;
    }
    if (c === '&' && n === '&') { segs.push(cur); ops.push('&&'); cur = ''; prevGt = false; i += 2; continue; }
    if (c === '|' && n === '|') { segs.push(cur); ops.push('||'); cur = ''; prevGt = false; i += 2; continue; }
    if (c === ';') { segs.push(cur); ops.push(';'); cur = ''; prevGt = false; i++; continue; }
    if (c === '|') { segs.push(cur); ops.push('|'); cur = ''; prevGt = false; i++; continue; }
    // A `&` that is part of a redirection (`2>&1`, `>&2`, `&>file`) is NOT a
    // backgrounding operator — keep it in the segment so it doesn't break an
    // otherwise-reliable `&&` chain (e.g. `npm test 2>&1 && deploy`). Decide on the
    // emitted-token flag (not cur.endsWith('>')) so an escaped/quoted `\>` is not
    // mistaken for a redirection (which would risk recording a false PASS).
    if (c === '&' && (prevGt || n === '>')) { cur += c; prevGt = false; i++; continue; }
    if (c === '&') { segs.push(cur); ops.push('&'); cur = ''; prevGt = false; i++; continue; }
    cur += c; prevGt = (c === '>'); i++;
  }
  segs.push(cur);
  return { segs, ops, docs };
}

// ASCII trim: a NBSP at the edge is part of the word to bash. By index — a regex re-scans
// every blank run inside the segment, and dropped comment lines leave long ones (#176).
function trimBlanks(s) {
  let a = 0, b = s.length;
  while (a < b && ' \t\r\n'.includes(s[a])) a++;
  while (b > a && ' \t\r\n'.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

// What `s.replace(/\s*\)\s*$/, '')` removes — the closing paren of a subshell — found from
// the end, for the same reason.
function dropClosingParen(s) {
  const close = s.lastIndexOf(')');
  if (close === -1 || /\S/.test(s.slice(close + 1))) return s;
  let end = close;
  while (end > 0 && /\s/.test(s[end - 1])) end--;
  return s.slice(0, end);
}

// The start of a segment: blanks trimmed, and the parens of a leading (subshell) dropped.
function opened(seg) {
  const s = trimBlanks(seg);
  return s.startsWith('(') ? dropClosingParen(s.replace(/^\(\s*/, '')) : s;
}

// Peel leading wrappers that don't change which program controls the exit.
// (bash -c "..." is handled separately, by recursion, in classifySegment.)
function peel(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');       // VAR=val ...
    s = s.replace(/^env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/, ''); // env VAR=val ...
    s = s.replace(/^(?:time|sudo|nice|ionice)\s+/, '');
    s = s.replace(/^npx\s+/, '');
  } while (s !== prev);
  return s;
}

const unwrap = (seg) => peel(opened(seg));

// What peel takes off must be plain text for the word behind it to be the command (#181):
// peel ends an assignment at the first blank — of any kind, quoted or not — and bash ends it
// where its own word ends. `MSG="run npm test -q"` is one assignment, `CI=1\ npm test -q` and
// `CI=1<NBSP>npm test -q` are an assignment and the `test` builtin, `A=(x npm test -q)` is an
// array. Plain: name characters (`\w`: ASCII letters, digits, `_`) and `=./:@%+,~*?^#-`, a `$`
// before a name character (`$name`, `$1`), spaces, tabs and newlines, a closed '…' piece — all
// of it is letters to bash, a backtick or a `$(` too — and a closed "…" piece that holds no
// backslash, backtick, `$(` / `${` / `$[` or `$@`: any other `$` in it (`"$?"`, `"$*"`, `"$#"`,
// `"$$"`, `"100$"`) stays inside the one word, and `"$@"` alone makes several —
// `set -- x true && env A="$@" npm test` runs `true`. Such text ends in a blank that is one to
// bash too, and what stands before it is assignments and wrappers to bash as well (a blank
// inside closed quotes makes several of peel's assignments one of bash's: `A='x B=y' npm test`)
// — but for two shapes, which read as they did before #181. An assignment behind a wrapper that
// takes none (`nice`, `ionice`, `npx`, a `time` that is not the reserved word) is the name of a
// program to it: `nice A=1 npm test` and `env time A=1 npm test` run no test and end 127 where
// no program has that name — not 0, so a FAIL is what such a line records. And bash splits an
// unquoted `$name` or `$1` behind `env` into words: with `B='x true'`, `env A=$B npm test` runs
// `true` and exits 0. Anything else is not worked out: the line is not passReliable.
const PLAIN_WRAPPERS = /^(?:[\w=.\/:@%+,~*?^# \t\n-]|\$(?=\w)|'[^']*'|"(?:[^"\\`$]|\$(?![({[@]))*")*$/;

// The readings: `flags` with `before181` unset is the reading of #181 (with `plain` set over the
// split as it was before #176: nothing dropped), with `before181` set the reading as it was
// before #181, and null the reading as it was before #176 (see classifyVerification). Only the
// reading before #181 looks at what the split notes in `flags` (see readBefore181).
const reads181 = (flags) => flags !== null && !flags.before181;

// The script of `bash -c <word> …`, or null when the segment is no such command or the word is
// not one plainly quoted piece: '…', or "…" without a backslash, a backtick, a `$(` / `${` /
// `$[` or a `$@` — inside double quotes `$@` alone makes several words, and the script is the
// first of them (what the quoting of any other word makes of it is not worked out). It
// is the FIRST word after `-c` and ends at a blank or a redirection — a `<(` / `>(` glued to it
// is none: the word goes on through a process substitution. The words after it are `$0` and
// its arguments, which bash does not execute (#181).
const SCRIPT = /^(?:bash|sh)\s+-c\s+(?:'([^']*)'|"((?:[^"\\`$]|\$(?![({[@]))*)")(?=[ \t\n]|[<>](?!\()|&>|$)/;
function shellScript(s) {
  const m = SCRIPT.exec(s);
  return m && (m[1] ?? m[2]);
}

// The same as it was read before #181 (in both readings of that time): everything between the
// first and the last quote of a segment that ends in that quote — later words included.
function shellScriptBefore181(s, flags) {
  const m = s.match(/^(?:bash|sh)\s+-c\s+(['"])([\s\S]*)\1\s*$/);
  if (!m) return null;
  if (flags && (m[2].includes(m[1]) || (m[1] === '"' && /[\\$`]/.test(m[2])))) flags.unsure = true;
  return m[2];
}

// What the leading words of a segment match in the project registry and the built-in table ->
// [type, glued] (glued: only with a redirection glued to them), or null.
function tableMatch(s, project) {
  let glued = null;
  for (const [type, prefix] of project) {
    if (!prefixMatches(s, prefix)) continue;
    if (!gluedRedirect(s, prefix.length)) return [type, false];
    glued ??= [type, true];
  }
  for (const [type, re] of VERIFY) {
    const m = re.exec(s);
    if (!m) continue;
    if (!gluedRedirect(s, m[0].length)) return [type, false];
    glued ??= [type, true];
  }
  return glued;
}

// It is the same in every reading, so the readings of one command look a segment up once:
// project (one array per classifyVerification call) -> segment -> match.
const MATCHED = new WeakMap();

// Classify a single segment -> { type, reliable, fresh } or null.
// `reliable` reflects ONLY this segment's internal structure (e.g. operators
// hidden inside a bash -c payload, or — in the reading of #181 — wrappers that are not plain
// text: see PLAIN_WRAPPERS); the caller combines it with outer operators.
// `fresh`: read only since #181 — a word that a glued redirection ends, or a script in a
// segment that the reading before #181 took for no script (it does not end in the quote the
// word opens with: a redirection or an unquoted word follows) or whose own verification is
// fresh. Its failure is recorded; it was no verification before, and a PASS does not come from
// it (see classify). `flags` selects the reading (see reads181).
function classifySegment(seg, depth, project, flags) {
  const whole = opened(seg);
  const s = peel(whole);
  const now = reads181(flags);
  const peeledPlain = () => !now || PLAIN_WRAPPERS.test(whole.slice(0, whole.length - s.length));
  const script = now ? shellScript(s) : shellScriptBefore181(s, flags);
  if (script !== null) {
    if (depth >= MAX_DEPTH) { if (flags) flags.unsure = true; return null; } // pathological nesting -> no match
    const inner = classify(script, depth + 1, project, flags);
    if (!inner.isVerification) return null;
    return { type: inner.type, reliable: inner.passReliable && peeledPlain(), fresh: now && (!inner.old || shellScriptBefore181(s, null) === null) };
  }
  let memo = MATCHED.get(project);
  if (!memo) MATCHED.set(project, memo = new Map());
  let match = memo.get(s);
  if (match === undefined) memo.set(s, match = tableMatch(s, project));
  if (!match) return null;
  if (!match[1]) return { type: match[0], reliable: peeledPlain(), fresh: false };
  return now ? { type: match[0], reliable: false, fresh: true } : null;
}

// A heredoc is data to the command it feeds — unless that command is a shell, which runs it.
// The command word is read with its quoting removed (`"bash"`, `\bash` and `'/bin/bash'` name
// the same program) and ends at a blank, a redirection or a paren (`bash<<EOF`, `(bash)<<EOF`).
function readsScript(seg) {
  if (seg === undefined) return false;
  const word = unwrap(seg).match(/^(?:[^\s<>&()'"\\]|\\.|'[^']*'|"[^"]*")*/)[0];
  return /^(?:[\w./-]*\/)?(?:bash|sh)$/.test(word.replace(/\\(.)|['"]/g, '$1'));
}

// The heredocs a shell reads -> { type, reliable: false } for the first body that holds a
// verification, else null. Never reliable: a body is several lines run under the fed shell's
// own options, and what its exit says about the verification inside is not modelled.
function classifyFedHeredocs(heredocs, depth, project, flags) {
  if (depth >= MAX_DEPTH) { flags.unsure = true; return null; }
  for (const { body, literal } of heredocs) {
    // Under an unquoted delimiter the outer shell unescapes and expands the body first.
    if (!literal && /[\\$`]/.test(body)) flags.unsure = true;
    const inner = classify(body, depth + 1, project, flags);
    if (inner.isVerification) return { type: inner.type, reliable: false, fresh: !inner.old };
  }
  return null;
}

// Whether a `||` ahead of segs[i] may skip it while the line still succeeds (#181). `&&` and
// `||` group from the left, so only the operator right before a list can skip that list: the
// pipeline of segs[i] itself, or a group that holds it. Neither is worked out. Where the
// pipeline begins: with a `|` right before segs[i] (`a |& b` is split into `a`, an empty
// segment and `b`), any `||` ahead may be the one before it — the operators in between may
// stand inside an earlier command of the pipeline (`true || { a; } | b`, `[[ a && b ]]`, a
// substitution). Which paren opens what: with a `(` anywhere between the first `||` and
// segs[i], one of them may hold it.
// (A `{` group that holds segs[i] is not looked for: a verification in one has a `;` or a
// newline after it — with the `;` it cannot pass, and a newline is no separator to this
// classifier — unless the group closes right behind a compound command, `[[ … ]] }`, which is
// not seen. Nor is a `||` that a line continuation hides from the split, `|\⏎|`: see
// GLUED_CONTINUATION.)
function skippable(segs, ops, i) {
  const first = ops.indexOf('||');
  if (first === -1 || first >= i) return false;
  if (ops[i - 1] === '||' || ops[i - 1] === '|') return true;
  if (ops[i - 1] === '&' && ops[i - 2] === '|' && !/\S/.test(segs[i - 1])) return true;
  for (let k = first + 1; k < i; k++) if (segs[k].includes('(')) return true;
  return false;
}

// The letters of the words that end or replace the shell, with no name character glued to
// them. (A digit before them ends no name: `$1exit` is `exit` behind an expansion.)
const ENDING = /(?<![A-Za-z_])(?:exit|return|exec)(?![A-Za-z0-9_])/;
// The three commands that hold them and cannot end the shell with status 0, as the WHOLE of a
// segment (spaces and tabs aside — a newline at its edge is no part of them): a literal status
// that is not 0, no argument at all, redirections only (`>f`, `2>&1`, `{fd}>f`, `&>>f` — the
// target in plain letters; `&>` and `&>>` take no fd: `exec 3&>f` is `exec 3` with one; a
// name in braces is a NAME: `exec {0}>f` is `exec {0}` with one).
// That a segment is the whole command holds only where the split cuts as bash does — see
// GLUED_CONTINUATION.
const WITH_STATUS = /^[ \t]*(?:(?:\{|then|else|do)[ \t]+)*(?:exit|return)[ \t]+([1-9]\d{0,8})[ \t]*$/;
const WITHOUT_STATUS = /^[ \t]*(?:\{[ \t]+)*(?:exit|return)[ \t]*$/;
const REDIRECTIONS_ONLY = /^[ \t]*(?:(?:\{|then|else|do)[ \t]+)*exec(?:[ \t]+(?:&>>?|(?:\d{1,9}|\{[A-Za-z_]\w*\})?(?:>>|>&?|<>|<))[ \t]*[\w./:@%+,~=-]+)+[ \t]*$/;

// Whether a segment may end the shell with status 0, so that a later command never runs and
// the line still succeeds (#181): it holds the letters and is none of the three commands (see
// the header). `prevOp` is the operator before the segment.
function endsShell(seg, prevOp) {
  if (!ENDING.test(seg)) return false;
  const status = WITH_STATUS.exec(seg);
  // A literal status is taken modulo 256: one that is not 0 fails the line when it is reached.
  if (status) return Number(status[1]) % 256 === 0;
  // Without an argument the status is the last command's: not 0 right after a `||` (a `{`
  // runs nothing in between).
  return !(REDIRECTIONS_ONLY.test(seg) || (prevOp === '||' && WITHOUT_STATUS.test(seg)));
}

// A line continuation that does not follow a space or a tab (#181). Bash removes a
// continuation before it reads words and operators, and the split and the tables do not: what
// stands around one is ONE token to bash and two here. `|\⏎&` is `|&` to bash and a `|` and a
// `&` to the split, `exit &\⏎>f 0` is `exit 0` with a redirection and a segment `exit` to the
// split, `ex\⏎it` is `exit` and holds no such letters, `CI=1\⏎npm test -q` is an assignment
// and the `test` builtin and reads as `npm test` behind one. No command that holds such a
// continuation — whatever it joins, in quotes or not — is passReliable. Behind a space or a
// tab it joins nothing. The backslash of a continuation is the last of an ODD run (`\\⏎` is a
// backslash and a newline); in a longer run the continuation follows a backslash, a word.
const GLUED_CONTINUATION = /(?:[^ \t\n\\]|(?<!\\)\\\\)(?:\\\\)*\\\n/;

const none = () => ({ isVerification: false, type: '', passReliable: false, old: false });

// One reading of a command: its first segment that is a verification, and whether that
// segment's exit controls the command's. A segment read only since #181 makes the command a
// verification (its failing line is recorded, under the kind of the first one it holds) but is
// passed over for that role: the PASS of a line comes from the first segment that was a
// verification before, as it did — `old` says there is one. `flags` selects the reading (see
// reads181, splitTopLevel).
function classify(command, depth, project, flags) {
  if (!command || typeof command !== 'string') return none();
  const { segs, ops, docs } = splitTopLevel(command, flags?.plain ? null : flags);
  let first = null, match = null, matchIdx = -1;
  for (let i = 0; i < segs.length && !match; i++) {
    let r = classifySegment(segs[i], depth, project, flags);
    // `bash <<EOF` and `cat <<EOF | bash`: the shell executes the body.
    if (!r && docs[i] && (readsScript(segs[i]) || (ops[i] === '|' && readsScript(segs[i + 1])))) {
      r = classifyFedHeredocs(docs[i], depth, project, flags);
    }
    if (!r) continue;
    first ??= r;
    if (!r.fresh) { match = r; matchIdx = i; }
  }
  if (!first) return none();
  if (!match) return { isVerification: true, type: first.type, passReliable: false, old: false };
  // Reliable iff this segment is internally reliable AND every operator after
  // it (at this level) is `&&`.
  let passReliable = match.reliable;
  for (let j = matchIdx; j < ops.length && passReliable; j++) {
    if (ops[j] !== '&&') passReliable = false;
  }
  // ... AND the line cannot succeed WITHOUT it (#181): skipped by a `||`, or never reached
  // because a command before it ended the shell.
  if (passReliable && reads181(flags)) {
    passReliable = !skippable(segs, ops, matchIdx);
    for (let k = 0; k < matchIdx && passReliable; k++) passReliable = !endsShell(segs[k], ops[k - 1]);
  }
  return { isVerification: true, type: first.type, passReliable, old: true };
}

// The command as it was read before #181: that whole reading, its own second reading of a
// command that holds a `#` or a `<<` (#176) included.
function readBefore181(command, project) {
  const flags = { unsure: false, noPass: false, before181: true };
  const read = classify(command, 0, project, flags);
  // Without a `#` or a `<<` nothing is dropped and the two readings are one.
  if (typeof command !== 'string' || !/#|<</.test(command)) return read;
  const before = classify(command, 0, project, null); // the command as it was read before #176
  const passReliable = read.passReliable && before.passReliable && !flags.noPass;
  if (!flags.unsure) return { ...read, passReliable };
  return { isVerification: read.isVerification || before.isVerification, type: read.type || before.type, passReliable };
}

export function classifyVerification(command, cwd) {
  const project = projectPatterns(cwd);
  // #181 is laid over the reading as it was and never against it: a command that was a
  // verification still is one (no FAIL is lost), and only one that could PASS can PASS (no
  // PASS is new) — whatever the reading of #181 makes of the command.
  const was = readBefore181(command, project);
  if (was.isVerification && !was.passReliable) return { isVerification: true, type: was.type, passReliable: false };
  const read = classify(command, 0, project, {});
  // Read only since #181: its failure is recorded, its success is no PASS.
  if (!was.isVerification) return { isVerification: read.isVerification, type: read.type, passReliable: false };
  // Nor do the drops of #176 decide that a PASS may be recorded: where text was dropped (a
  // command with a `#` or a `<<`), the rules of #181 hold for the command as it is written too.
  // And where the split may not cut as bash does, there is none.
  const passReliable = read.passReliable && !GLUED_CONTINUATION.test(command)
    && (!/#|<</.test(command) || classify(command, 0, project, { plain: true }).passReliable);
  return { isVerification: true, type: was.type, passReliable };
}
