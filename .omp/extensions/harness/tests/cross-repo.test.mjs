// tests/cross-repo.test.mjs — the cross-repo discipline guard (#15 ①②) and its repo identity.
//
// Run: node --test .omp/extensions/harness/tests/cross-repo.test.mjs
//
// Fixtures: a SESSION repo (with AGENTS.md), a linked WORKTREE of it (an Orca card), an
// EXTERNAL repo that carries discipline (AGENTS.md), and a VAULT repo that carries none (the
// sum skill's private backup target). Every case is a negative/positive pair across those:
//   ① a mutation into EXTERNAL is blocked until EXTERNAL/AGENTS.md is in the session's read
//     ledger, then passes; the same mutation into VAULT passes with a warning; into WORKTREE or
//     a non-repo path it is silent.
//   ② a commit/push into EXTERNAL is blocked regardless of the ledger (both `git -C` and
//     `cd … &&` spellings, and behind bash -c); into VAULT it passes (out of jurisdiction, the
//     documented semantics); into WORKTREE it passes (same repo); an unresolvable target fails
//     closed. The last group drives the REAL index.ts handlers so the wiring is tested, not
//     just the helpers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { physicalResolve, repoIdentity, repoToplevel } from '../gates/repo-root.mjs';
import { absolutize, shellWriteTargets, isGitPush } from '../gates/git-commit-detect.mjs';
import { crossRepoBashVerdict, crossRepoMutationVerdict } from '../gates/cross-repo.mjs';
import { recordReads } from '../gates/state-origin.mjs';
import { loadHarness, ctxFor } from './helpers/harness-handlers.mjs';
import { mkdtempReal } from './helpers/real-tmpdir.mjs';
import { hasCapability, skipUnless } from './helpers/capabilities.mjs';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
delete process.env.CDPATH;   // a relative `cd` under CDPATH puts the commit target in doubt (#149): the suite must not inherit one
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

function repo(root, name, files) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}

/** session + worktree + external(discipline) + vault(none), torn down after `fn`. */
async function withFixture(fn) {
  const root = mkdtempReal('xrepo-');
  try {
    const session = repo(root, 'session', { 'AGENTS.md': '# session rules\n', 'a.txt': 'a\n' });
    const external = repo(root, 'external', { 'AGENTS.md': '# external rules\n', 'b.txt': 'b\n' });
    const vault = repo(root, 'vault', { 'note.md': 'n\n' });
    const worktree = join(root, 'card');
    git(session, 'worktree', 'add', '-q', worktree, '-b', 'card');
    const markRead = (file) => recordReads(session, [file]);
    return await fn({ root, session, external, vault, worktree, markRead });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const firstLine = (v) => (v?.block ?? v?.warn ?? '').split('\n')[0];

// --- repo-root: identity is the common git dir ---------------------------------------------

test('repo-root: a linked worktree shares the session identity; another repo does not; non-repo paths are null', async () => {
  await withFixture(({ root, session, external, worktree }) => {
    assert.equal(repoIdentity(worktree), repoIdentity(session), 'worktree and main checkout are ONE repo');
    assert.notEqual(repoIdentity(external), repoIdentity(session));
    assert.equal(repoToplevel(join(worktree, 'new', 'deep', 'file.md')), worktree, 'a not-yet-existing file is attributed through its first existing ancestor');
    assert.equal(repoToplevel(join(session, 'a.txt')), session, 'a file path resolves to its repo toplevel');
    assert.equal(repoIdentity(root), null, 'the fixture root is not a repo');
    assert.equal(repoToplevel(''), null);
  });
});

// --- shellWriteTargets: what a command line writes, statically ------------------------------
// `cd` is followed only into a directory that EXISTS (the shell stays put otherwise), so these
// run on a real tree: <root>/base/repo (B), <root>/base/other, <root>/ext, B/sub.
function withTree(fn) {
  const root = mkdtempReal('xscan-');
  try {
    const B = join(root, 'base', 'repo');
    for (const d of [join(B, 'sub'), join(root, 'base', 'other'), join(root, 'ext')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(B, 'sub', 'x.txt'), 'x\n');
    mkdirSync(join(root, 'ext', 'inner'));
    if (hasCapability('symlink')) symlinkSync(join(root, 'ext', 'inner'), join(B, 'link'));   // B/link -> ext/inner (only the symlink-gated test below reads it)
    return fn({ root, B, other: join(root, 'base', 'other'), ext: join(root, 'ext') });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('shellWriteTargets: git commit/push targets follow -C chains, one literal cd and bash -c; unresolvable forms report unknown', () => {
  withTree(({ B, other, ext }) => {
    const gitOf = (cmd) => shellWriteTargets(cmd, B).git;
    assert.deepEqual(gitOf('git commit -m x'), [{ dir: B, verb: 'commit' }]);
    assert.deepEqual(gitOf('git -C ../other commit -m x'), [{ dir: other, verb: 'commit' }]);
    assert.deepEqual(gitOf('cd ../other && git commit -m x'), [{ dir: other, verb: 'commit' }]);
    assert.deepEqual(gitOf(`cd ${ext}; git push origin HEAD`), [{ dir: ext, verb: 'push' }]);
    assert.deepEqual(gitOf(`bash -c 'cd ${ext} && git commit -m x'`), [{ dir: ext, verb: 'commit' }]);
    assert.deepEqual(gitOf(`git commit -m "cd ${ext}"`), [{ dir: B, verb: 'commit' }], 'a quoted message is one token');
    assert.deepEqual(gitOf('git add . && git commit -m x'), [{ dir: B, verb: 'commit' }]);
    assert.deepEqual(gitOf(`sudo -u git -E git -C ${ext} commit`), [{ dir: ext, verb: 'commit' }], 'every wrapper candidate is tried');
    assert.deepEqual(gitOf('git --git-dir=/x/.git status && git commit -m x'), [{ dir: B, verb: 'commit' }], 'a redirected READ does not poison the line (N1)');
    assert.deepEqual(gitOf('git status'), []);
    const unknowns = [
      'cd "$DIR" && git commit -m x', `pushd ${ext} && git commit`, `env -C ${ext} git commit`,
      'GIT_DIR=/x/.git git commit', `env GIT_DIR=${ext}/.git git push`, `env GIT_DIR=${ext}/.git bash -c 'git push'`,
      'for d in a b; do git -C $d commit; done', 'cd && git push', 'cd - && git commit',
      `cd ${ext} || cd ${B}; git commit -m x`,            // two cds: the model has one cwd (C2)
      `cd ${ext}; cd /definitely/missing; git push`,       // a failed cd leaves the shell in ext (C2)
      `cd ${ext}; (cd ${B}); git commit -m x`,             // a subshell cd restores on exit (C2)
      `eval 'cd ${ext} && git commit -m x'`,               // an eval payload naming a commit (C6)
      `git -C ${ext} -c alias.c=commit c`,                 // argv-local alias (N3)
      'git --git-dir=/x/.git commit -m x', 'git -C $(pwd) commit',
      `git --git-dir=${ext}/.git --attr-source HEAD push`,  // a value swallowed as the verb (r2 X2)
      `git --git-dir=${ext}/.git --no-replace-objects --attr-source HEAD push`,
      `export GIT_DIR=${ext}/.git; git push`,              // a standalone/exported retarget carries forward (r2 A2)
      `GIT_DIR=${ext}/.git; git push`,
      `cd ${B}/sub/x.txt 2>/dev/null; git commit -m x`,    // cd into a FILE does not move the shell (r2 A3)
      `declare -x GIT_DIR=${ext}/.git; git push`,          // r3 C2
    ];
    for (const cmd of unknowns) assert.ok(shellWriteTargets(cmd, B).unknown, `must be unknown: ${cmd}`);
    assert.ok(shellWriteTargets('git commit -m x', B, { GIT_DIR: '/o/.git' }).unknown, 'a retargeting call env is unknown');
    assert.equal(shellWriteTargets('git -c alias.st=status st && git commit -m x', B).unknown, null, 'a read-only alias is not a finding (r2 X4)');
    assert.ok(shellWriteTargets('git -c alias.c=commit c', B).unknown, 'an alias standing for commit is');
    assert.equal(shellWriteTargets('git -C "$D" init -q && git -C "$D" add -A', B).unknown, null, 'an unexpanded -C on a non-write verb is not a finding');
    assert.ok(shellWriteTargets('git -C "$D" commit -m x', B).unknown, 'an unexpanded -C on a commit is');
    assert.equal(shellWriteTargets('cd "$DIR" && git status', B).unknown, null, 'an unknown cwd matters only for a commit/push');
    assert.equal(shellWriteTargets('echo $(date) && git commit -m x', B).unknown, null, 'a substitution outside a cd does not move the cwd');
    assert.deepEqual(gitOf('echo $(date) && git commit -m x'), [{ dir: B, verb: 'commit' }]);
    assert.deepEqual(gitOf(`git -C ${ext} --attr-source HEAD commit`), [{ dir: ext, verb: 'commit' }], 'a known value-taking global is walked (r2 X2)');
    assert.equal(shellWriteTargets(`git --git-dir=${ext}/.git show-ref && git -C "$R" --version`, B).unknown, null, 'read verbs and terminal options beside a redirect global are not findings (r3 C3)');
    assert.ok(shellWriteTargets(`git -C ${ext} --shallow-file x push`, B).git.some((g) => g.verb === 'push'), '--shallow-file takes a value (r3 N7)');
    assert.deepEqual(gitOf(`cd ${ext} 2>/dev/null && git commit -m x`), [{ dir: ext, verb: 'commit' }], 'a redirection on the cd segment is not an operand (r4-1)');
    assert.deepEqual(gitOf(`git -C ${ext} 2>/dev/null push`), [{ dir: ext, verb: 'push' }], 'a redirection before the verb is not the verb (r4-5)');
    assert.deepEqual(gitOf(`git -C ${ext} commit --help`), [], '`git commit --help` prints and exits (r4-8)');
    assert.equal(shellWriteTargets('git -c alias.c=commit --version', B).unknown, null);
    assert.ok(isGitPush('git -C /x push') && !isGitPush('git log --grep push'));
  });
});

test('shellWriteTargets: `cd link/..` is logical, `cd -P link/..` is physical', { skip: skipUnless('symlink') }, () => {
  withTree(({ B, ext }) => {
    const gitOf = (cmd) => shellWriteTargets(cmd, B).git;
    assert.deepEqual(gitOf(`cd ${B}/link/.. && git push`), [{ dir: B, verb: 'push' }], 'cd is logical like bash: link/.. is the link\'s parent');
    assert.deepEqual(gitOf(`cd -P ${B}/link/.. && git push`), [{ dir: ext, verb: 'push' }], 'cd -P is physical: link/.. is the TARGET\'s parent (r3 C1)');
  });
});

test('shellWriteTargets: a cwd shifter behind `time` and a relative cd under CDPATH put later commits in doubt, and change nothing else (#149)', () => {
  withTree(({ B, ext }) => {
    const scan = (cmd, env) => shellWriteTargets(cmd, B, env);
    // `time` is a keyword: the shifter runs in this shell and the commit after it may land anywhere.
    for (const cmd of [`time cd ${ext} && git commit -m x`, `time -p cd ${ext} && git commit -m x`, `time -- cd ${ext}; git push`, `time time cd ${ext} && git commit -m x`,
      `time command cd ${ext} && git commit -m x`, `time builtin cd ${ext} && git commit -m x`, `! time cd ${ext}; git commit -m x`, `time ! cd ${ext}; git commit -m x`,
      `time { cd ${ext}; } && git commit -m x`, `time pushd ${ext} && git commit -m x`, `time popd; git commit -m x`, `time eval "cd ${ext}" && git commit -m x`,
      `time source env.sh; git commit -m x`, `time eval 'cd ${ext} && git commit -m x'`, `time cd ${ext}; bash -c 'git commit -m x'`, `time cd sub && git -C ${ext} commit -m x`]) {
      assert.ok(scan(cmd).unknown, `must be unknown: ${cmd}`);
    }
    // Not a shifter behind `time`, a shifter in another shell, or no commit after it: no finding.
    assert.deepEqual([scan('time git commit -m x').git, scan('time git commit -m x').unknown], [[{ dir: B, verb: 'commit' }], null]);
    assert.equal(scan(`time cd ${ext} && git status`).unknown, null, 'the doubt matters only for a commit/push');
    assert.equal(scan(`git commit -m x; time cd ${ext}`).unknown, null, 'a commit BEFORE the timed cd is not in doubt');
    assert.equal(scan(`bash -c 'time cd ${ext}'; git commit -m x`).unknown, null, 'a cd in a child shell does not move this one');
    assert.equal(scan(`sudo cd ${ext}; git commit -m x`).unknown, null, 'only `time` is a keyword — other wrappers run a program');
    // The tracked cwd, and with it the attribution of file operands, is what it was before #149.
    assert.deepEqual(scan(`time cd ${ext} && rm f`).files, [join(B, 'f')]);
    assert.deepEqual(scan('time cd /definitely/missing; rm f').files, [join(B, 'f')]);
    assert.deepEqual(scan(`time eval rm ${ext}/f`).files, [join(ext, 'f')]);
    assert.deepEqual(scan('time rm f').files, [join(B, 'f')]);
    // CDPATH: bash looks a relative operand up in the CDPATH entries before the cwd.
    for (const [cmd, env] of [['cd sub && git commit -m x', { CDPATH: ext }], ['cd -P sub && git commit -m x', { CDPATH: ext }], ['cd sub/../sub && git push', { CDPATH: ext }],
      [`CDPATH=${ext} cd sub && git commit -m x`], [`CDPATH=${ext}; cd sub && git commit -m x`], [`export CDPATH=${ext}; cd sub && git commit -m x`],
      [`declare CDPATH=${ext}; cd sub && git commit -m x`], [`CDPATH+=${ext} cd sub && git commit -m x`], [`CDPATH=${ext}; bash -c 'cd sub && git commit -m x'`]]) {
      assert.ok(scan(cmd, env).unknown, `must be unknown: ${cmd}`);
    }
    for (const cmd of ['cd ./sub && git commit -m x', `cd ${B}/sub && git commit -m x`]) {
      assert.deepEqual([scan(cmd, { CDPATH: ext }).git, scan(cmd, { CDPATH: ext }).unknown], [[{ dir: join(B, 'sub'), verb: 'commit' }], null], `bash skips the CDPATH search: ${cmd}`);
    }
    assert.deepEqual([scan('cd .. && git commit -m x', { CDPATH: ext }).git, scan('cd .. && git commit -m x', { CDPATH: ext }).unknown], [[{ dir: join(B, '..'), verb: 'commit' }], null]);
    assert.deepEqual([scan('cd sub && rm f', { CDPATH: ext }).files, scan('cd sub && rm f', { CDPATH: ext }).unknown], [[join(B, 'sub', 'f')], null], 'file operands follow the cd as before; no commit, no finding');
    assert.equal(scan('cd sub && git commit -m x', { CDPATH: '' }).unknown, null, 'an empty CDPATH in the call env is not set');
  });
});

test('shellWriteTargets: file mutators and output redirections name literal operands only', () => {
  withTree(({ B, other, ext }) => {
    const filesOf = (cmd) => shellWriteTargets(cmd, B).files;
    assert.deepEqual(filesOf('cp a.md ../other/b.md'), [`${B}/../other/b.md`], 'cp destination only, as spelled (repo-root resolves `..` physically)');
    assert.deepEqual(filesOf(`cp -t ${ext} a b`), [ext]);
    assert.deepEqual(filesOf(`cp -t${ext} a b`), [ext], 'glued -tDIR (C5)');
    assert.deepEqual(filesOf(`mv ${ext}/README.md /tmp/x`), [join(ext, 'README.md'), '/tmp/x'], 'mv touches both ends (C5)');
    assert.deepEqual(filesOf(`mv -t ${ext} a b`), ['a', 'b'].map((f) => join(B, f)).concat(ext), 'mv -t DIR keeps the destination (r2 X1)');
    assert.deepEqual(filesOf(`mv --target-directory=${ext} a`), [join(B, 'a'), ext]);
    assert.deepEqual(filesOf(`install -d ${ext}/new`), [join(ext, 'new')], 'install -d creates directories (C5)');
    assert.deepEqual(filesOf(`echo hi > ${ext}/file.txt`), [join(ext, 'file.txt')]);
    assert.deepEqual(filesOf(`echo hi>${ext}/file.txt`), [join(ext, 'file.txt')], 'glued redirection (C4)');
    assert.deepEqual(filesOf(`printf x>>${ext}/log`), [join(ext, 'log')]);
    assert.deepEqual(filesOf(`git commit -m '>${ext}/f'`), [], 'a quoted > is not a redirection (C4)');
    assert.deepEqual(filesOf(`cat x 2>&1 | tee ${ext}/out.log`), [join(ext, 'out.log')], '2>&1 is an fd duplicate, not a file');
    assert.deepEqual(filesOf('cd sub && echo > out.txt'), [join(B, 'sub', 'out.txt')], 'relative operands follow a literal cd');
    assert.deepEqual(filesOf('sed -n p ../ext/f'), [], 'sed without -i reads');
    assert.ok(filesOf(`sed -i s/a/b/ ${ext}/f`).includes(join(ext, 'f')));
    assert.deepEqual(filesOf('rm -rf /tmp/x $TMP/y'), ['/tmp/x'], 'an unexpanded operand is not a literal path');
    assert.deepEqual(filesOf(`sudo rm ${ext}/f`), [join(ext, 'f')], 'a wrapper does not hide the mutator');
    assert.deepEqual(filesOf(`sudo -u git rm ${ext}/f`), [join(ext, 'f')], 'a wrapper VALUE spelled like a program does not hide it either (N4)');
    assert.deepEqual(filesOf('cd "$D" && rm f && rm /abs/g'), ['/abs/g'], 'unknown cwd drops relative operands, keeps absolute ones');
    assert.deepEqual(filesOf('ls -la'), []);
    assert.deepEqual(filesOf(`cp a.txt ${ext}/x 2>/dev/null`), ['/dev/null', join(ext, 'x')], 'a trailing redirection is not the destination (r3 N1)');
    assert.deepEqual(filesOf(`cp a.txt ${ext}/x >/dev/null 2>&1`), ['/dev/null', join(ext, 'x')]);
    assert.deepEqual(filesOf(`ln -s target ${ext}/link </dev/null`), [join(ext, 'link')]);
    assert.deepEqual(filesOf(`mv -t${ext} a`), [join(B, 'a'), ext], 'glued -t is non-greedy (r3 N2)');
    assert.deepEqual(filesOf(`cp -rvt ${ext} a`), [ext], 'a bundle ending in t takes the next token');
    assert.deepEqual(filesOf(`rsync -rtv docs/ ${ext}/docs/`), [`${ext}/docs/`], 'rsync -t is --times, not a target (r3 N2)');
    assert.deepEqual(filesOf(`mv --target-dir=${ext} a`), [join(B, 'a'), ext], 'GNU option prefix (r3 N6)');
    assert.deepEqual(filesOf(`command rm ${ext}/f && command cp a ${ext}/x`), [join(ext, 'f'), join(ext, 'x')], 'behind `command` (r3 N3)');
    assert.deepEqual(filesOf(`echo hi &> ${ext}/out.log`), [join(ext, 'out.log')], '&>word writes both streams to a file (r3 N5; the `>&word` spelling is a lexer residual)');
    assert.deepEqual(filesOf('echo hi >&2 && echo x >&-'), [], 'fd duplicate / close');
    assert.deepEqual(filesOf(`command -p rm ${ext}/f`), [join(ext, 'f')], '`command -p` (r4-2)');
    assert.deepEqual(filesOf(`cp -Stmp a ${ext}/x`), [join(ext, 'x')], '-S takes a glued value: not `-t mp` (r4-3)');
    assert.deepEqual(filesOf(`cp --suffix .bak a ${ext}/x`), [join(ext, 'x')], '--suffix takes the next token');
    assert.deepEqual(filesOf(`install -oroot -m755 a ${ext}/x`), [join(ext, 'x')]);
    assert.deepEqual(filesOf(`install -tbuild a`), [join(B, 'build')], '-tbuild is a target dir, not `-d`');
    assert.deepEqual(filesOf(`install -dm755 ${ext}/new`), [join(ext, 'new')], '-d before a value letter still creates directories');
    assert.deepEqual(filesOf(`touch -r ${ext}/x ${B}/y`), [join(B, 'y')], 'touch -r is a reference, not a target');
    assert.deepEqual(filesOf(`chmod +x ${ext}/script`), ['+x', join(ext, 'script')].map((p) => (p.startsWith('/') ? p : join(B, p))), 'chmod is a mutator (r4-6); the mode operand is harmless');
    assert.deepEqual(filesOf(`cd ${ext} 2>/dev/null && rm f`), ['/dev/null', join(ext, 'f')], 'relative operand after a redirected cd (r4-1)');
  });
});

// --- ① mutation verdicts ----------------------------------------------------------------

test('① a mutation into another discipline-bearing repo is blocked until its AGENTS.md is read; vault warns; worktree and non-repo are silent', async () => {
  await withFixture(({ session, external, vault, worktree, markRead }) => {
    const before = crossRepoMutationVerdict(join(external, 'b.txt'), session);
    assert.match(before?.block ?? '', /another repo .* whose discipline has not been loaded/);
    assert.match(before.block, new RegExp(`Read ${join(external, 'AGENTS.md')}`));
    assert.match(crossRepoMutationVerdict(join(external, 'new', 'file.md'), session)?.block ?? '', /HARNESS BLOCK/, 'a new file in that repo is attributed too');
    assert.match(crossRepoMutationVerdict(join(vault, 'x.md'), session)?.warn ?? '', /no AGENTS.md\/CLAUDE.md\/.cursorrules/);
    assert.equal(crossRepoMutationVerdict(join(worktree, 'a.txt'), session), null, 'a linked worktree is the session repo');
    assert.equal(crossRepoMutationVerdict(join(session, 'a.txt'), session), null);
    assert.equal(crossRepoMutationVerdict('/tmp/scratch.txt', session), null, 'outside any repo: nothing to load');
    // Reading some OTHER file of that repo is not loading its discipline.
    markRead(join(external, 'b.txt'));
    assert.match(crossRepoMutationVerdict(join(external, 'b.txt'), session)?.block ?? '', /HARNESS BLOCK/);
    markRead(join(external, 'AGENTS.md'));
    assert.equal(crossRepoMutationVerdict(join(external, 'b.txt'), session), null, 'passes once AGENTS.md is in the ledger');
    assert.equal(crossRepoMutationVerdict(join(external, 'new', 'file.md'), session), null);
  });
});

test('① symlinks: a link INTO another repo\'s subtree attributes to that repo; a link TO a repo is read through the link (C1)', { skip: skipUnless('symlink') }, async () => {
  await withFixture(({ root, session, external, markRead }) => {
    mkdirSync(join(external, 'src'));
    symlinkSync(join(external, 'src'), join(session, 'vendor'));                 // session/vendor -> external/src (npm link shape)
    assert.match(crossRepoMutationVerdict(join(session, 'vendor', 'x.ts'), session)?.block ?? '', /HARNESS BLOCK/, 'a lexical walk would have found the SESSION .git first');
    assert.match(crossRepoMutationVerdict(`${session}/vendor/../x.ts`, session)?.block ?? '', /HARNESS BLOCK/, '`link/..` is the link TARGET\'s parent, not the link\'s (r2 X3)');
    assert.equal(crossRepoMutationVerdict(`${session}/sub/../a.txt`, session), null, 'a plain `..` still resolves inside the session repo');
    symlinkSync(external, join(root, 'link'));                                   // root/link -> external (a symlinked checkout)
    assert.match(crossRepoMutationVerdict(join(root, 'link', 'b.txt'), session)?.block ?? '', /HARNESS BLOCK/);
    markRead(join(root, 'link', 'AGENTS.md'));                                   // read THROUGH the link, as an agent would
    assert.equal(crossRepoMutationVerdict(join(root, 'link', 'b.txt'), session), null, 'the ledger spelling via the link counts');
    assert.equal(crossRepoMutationVerdict(join(session, 'vendor', 'x.ts'), session), null, 'and so does the physical repo it names');
  });
});

test('① CLAUDE.md is the discipline file when a repo has no AGENTS.md', async () => {
  await withFixture(({ root, session, markRead }) => {
    const legacy = repo(root, 'legacy', { 'CLAUDE.md': '# legacy rules\n', 'c.txt': 'c\n' });
    assert.match(crossRepoMutationVerdict(join(legacy, 'c.txt'), session)?.block ?? '', new RegExp(`Read ${join(legacy, 'CLAUDE.md')}`));
    markRead(join(legacy, 'CLAUDE.md'));
    assert.equal(crossRepoMutationVerdict(join(legacy, 'c.txt'), session), null);
  });
});

// --- ② bash verdicts --------------------------------------------------------------------

test('② commit/push into another discipline-bearing repo is blocked in every spelling, regardless of the ledger; vault and worktree pass', async () => {
  await withFixture(({ session, external, vault, worktree, markRead }) => {
    const verdict = (command) => crossRepoBashVerdict({ command, sessionCwd: session });
    markRead(join(external, 'AGENTS.md'));                       // ② does not care about the ledger
    for (const cmd of [`git -C ${external} commit -m x`, `cd ${external} && git commit -m x`, `git -C ${external} push origin main`,
      `cd ${external}; git push`, `bash -c 'cd ${external} && git commit -m x'`, `git -C ${external} add -A && git -C ${external} commit -m x`]) {
      const v = verdict(cmd);
      assert.match(v?.block ?? '', /targets another repo/, `must block: ${cmd}`);
      assert.match(v.block, /session whose cwd is that repo/, 'the block names the sanctioned path');
    }
    assert.equal(verdict('git commit -m x'), null, 'plain commit in the session repo');
    assert.equal(verdict(`git -C ${worktree} commit -m x`), null, 'a linked worktree is the same repo');
    assert.equal(verdict(`cd ${worktree} && git commit -m x`), null);
    assert.equal(verdict(`git -C ${vault} commit -m x && git -C ${vault} push`), null, 'no discipline, no harness: out of jurisdiction (sum vault)');
    assert.equal(verdict(`mkdir -p ${vault}/proj/sum && cp a.txt ${vault}/proj/sum/`)?.block, undefined, 'vault file copies warn at most');
  });
});

test('② an unresolvable commit/push target fails closed; a harness-bearing repo without AGENTS.md is still in jurisdiction', async () => {
  await withFixture(({ root, session, external }) => {
    const verdict = (command, extra = {}) => crossRepoBashVerdict({ command, sessionCwd: session, ...extra });
    for (const cmd of ['cd "$DIR" && git commit -m x', 'pushd /somewhere && git commit', 'env -C /somewhere git commit -m x', 'cd && git push',
      `cd ${external} || cd ${session}; git commit -m x`, `cd ${external}; cd /definitely/missing; git push`, `cd ${external}; (cd ${session}); git commit -m x`,
      `eval 'cd ${external} && git commit -m x'`, `env GIT_DIR=${external}/.git git push`]) {
      assert.match(verdict(cmd)?.block ?? '', /cannot resolve which repo .* failing closed/, `must fail closed: ${cmd}`);
    }
    assert.match(verdict('git push', { env: { GIT_DIR: join(external, '.git') } })?.block ?? '', /failing closed/, 'a retargeting call env fails closed for push too (C3)');
    assert.equal(verdict('cd "$DIR" && git status'), null, 'read-only git after an unknown cd is not a finding');
    assert.equal(verdict('git --git-dir=/x/.git log -1 && git commit -m x'), null, 'a redirected read beside a session commit is not a finding (N1)');
    const consumer = repo(root, 'consumer', { 'README.md': 'r\n' });
    mkdirSync(join(consumer, '.omp', 'extensions', 'harness'), { recursive: true });
    assert.match(verdict(`git -C ${consumer} commit -m x`)?.block ?? '', /targets another repo/);
  });
});

// --- #149: `time cd`, CDPATH, and the verdicts of the issue's table ------------------------
// Where each commit really lands was measured with bash 5.2.21 (2026-11-21 and 2026-11-24,
// fixture repos; harness_integration_contract "Cross-repo guard: `time cd`, CDPATH …").

test('② `time cd <other repo> && git commit` fails closed: the `time` keyword leaves the cd in the current shell (#149 AC1)', async () => {
  await withFixture(({ session, external, worktree }) => {
    const verdict = (command) => crossRepoBashVerdict({ command, sessionCwd: session });
    // Every commit below lands in the OTHER repo.
    for (const cmd of [`time cd ${external} && git commit -m x`, `time -p cd ${external} && git commit -m x`, `time -- cd ${external} && git commit -m x`,
      `time time cd ${external} && git commit -m x`, `time command cd ${external} && git commit -m x`, `time builtin cd ${external} && git commit -m x`,
      `! time cd ${external}; git commit -m x`, `time ! cd ${external}; git commit -m x`, `time { cd ${external}; } && git commit -m x`,
      `time pushd ${external} && git commit -m x`, `time eval "cd ${external}" && git commit -m x`, `time cd ${external}; git push`]) {
      assert.match(verdict(cmd)?.block ?? '', /cannot resolve which repo .* failing closed/, `must fail closed: ${cmd}`);
    }
    assert.match(verdict(`time cd ${external} && git commit -m x`).block, /behind `time`/, 'the block names the reason');
    assert.equal(verdict('time git commit -m x'), null, '`time` in front of the commit itself is not a shifter');
    assert.equal(verdict(`time cd ${external} && git status`), null, 'no commit, no finding');
    // The target is not followed, so a timed cd that stays inside the session repo is blocked
    // as well, and so are `\time` / `command time` (they run /usr/bin/time, whose `cd` child
    // cannot move the shell, but tokenize like the keyword): false blocks, in the safe direction.
    for (const cmd of [`time cd ${worktree} && git commit -m x`, `\\time cd ${external}; git commit -m x`, `command time cd ${external}; git commit -m x`]) {
      assert.match(verdict(cmd)?.block ?? '', /failing closed/, `false block, kept: ${cmd}`);
    }
  });
});

test('② the six spellings of the #149 table (AC2): the two false blocks stay blocked', async () => {
  await withFixture(({ session, external }) => {
    const verdict = (command) => crossRepoBashVerdict({ command, sessionCwd: session });
    assert.match(verdict(`cd ${external} && git commit -m x`)?.block ?? '', /targets another repo/);        // lands in external
    assert.match(verdict(`git -C ${external} commit -m x`)?.block ?? '', /targets another repo/);           // lands in external
    assert.match(verdict(`time cd ${external} && git commit -m x`)?.block ?? '', /failing closed/);         // lands in external — was ALLOWED
    // The next two commit in the SESSION repo (the cd runs in the pipeline's subshell / never
    // runs). They stay blocked: the scan cannot tell them from a cd that did run.
    assert.match(verdict(`cd ${external} | cat; git commit -m x`)?.block ?? '', /targets another repo/);
    assert.match(verdict(`false && cd ${external}; git commit -m x`)?.block ?? '', /targets another repo/);
    assert.equal(verdict('git commit -m x'), null);                                                         // lands in the session repo
  });
});

test('② a relative `cd` under CDPATH is not trusted: the commit fails closed (#149 AC3)', async () => {
  await withFixture(({ root, session }) => {
    // <root>/external is the other repo; the session repo has its own ./external directory. With
    // CDPATH=<root>, bash resolves `cd external` to <root>/external and the commit lands there.
    mkdirSync(join(session, 'external'));
    const verdict = (command, env) => crossRepoBashVerdict({ command, sessionCwd: session, env });
    assert.equal(verdict('cd external && git commit -m x'), null, 'without CDPATH the cd stays in the session repo');
    for (const cmd of ['cd external && git commit -m x', 'cd -P external && git commit -m x', 'cd external/../external && git commit -m x']) {
      assert.match(verdict(cmd, { CDPATH: root })?.block ?? '', /failing closed/, `CDPATH in the call env: ${cmd}`);
    }
    assert.match(verdict('cd external && git commit -m x', { CDPATH: root }).block, /CDPATH/, 'the block names the reason');
    for (const cmd of [`CDPATH=${root} cd external && git commit -m x`, `CDPATH=${root}; cd external && git commit -m x`,
      `export CDPATH=${root}; cd external && git commit -m x`, `declare CDPATH=${root}; cd external && git commit -m x`,
      `CDPATH+=${root} cd external && git commit -m x`]) {
      assert.match(verdict(cmd)?.block ?? '', /failing closed/, `CDPATH set in the line: ${cmd}`);
    }
    // bash skips the CDPATH search for an absolute operand and for one that starts with `./` or `../`.
    for (const cmd of ['cd ./external && git commit -m x', 'cd ../session/external && git commit -m x', `cd ${session}/external && git commit -m x`]) {
      assert.equal(verdict(cmd, { CDPATH: root }), null, `not searched through CDPATH: ${cmd}`);
    }
    // An inline `CDPATH=` (empty) does switch the search off in bash; any CDPATH assignment in
    // the line is read as "set" all the same — a false block, spelled away with `cd ./external`.
    assert.match(verdict('CDPATH= cd external && git commit -m x')?.block ?? '', /failing closed/);
    process.env.CDPATH = root;
    try {
      assert.match(verdict('cd external && git commit -m x')?.block ?? '', /failing closed/, 'CDPATH inherited from the omp process');
      assert.equal(verdict('cd external && git commit -m x', { CDPATH: '' }), null, 'an empty CDPATH in the call env overrides the inherited one');
    } finally { delete process.env.CDPATH; }
  });
});

// --- wiring: the real index.ts handlers -----------------------------------------------------

test('wiring: tool_call blocks an edit/write and a commit into another discipline-bearing repo, passes the worktree and the read-proven edit', async () => {
  const { handlers } = await loadHarness();
  const toolCall = handlers.tool_call[0];
  await withFixture(async ({ session, external, worktree, markRead }) => {
    const ctx = ctxFor(session);
    const edit = await toolCall({ toolName: 'edit', toolCallId: 'e1', input: { path: join(external, 'b.txt'), input: `[${join(external, 'b.txt')}#AB12]\nPUT 1.=1:\n+x\n` } }, ctx);
    assert.equal(edit?.block, true);
    assert.match(edit.reason, /whose discipline has not been loaded/);
    const write = await toolCall({ toolName: 'write', toolCallId: 'w1', input: { path: join(external, 'new.md'), content: 'x' } }, ctx);
    assert.equal(write?.block, true);
    const commit = await toolCall({ toolName: 'bash', toolCallId: 'b1', input: { command: `cd ${external} && git commit -m x` } }, ctx);
    assert.equal(commit?.block, true);
    assert.match(commit.reason, /targets another repo/);
    const cardCommit = await toolCall({ toolName: 'bash', toolCallId: 'b2', input: { command: `git -C ${worktree} commit --allow-empty -m x` } }, ctx);
    assert.equal(cardCommit, undefined, 'a linked worktree commit is not blocked');
    markRead(join(external, 'AGENTS.md'));
    const writeAfter = await toolCall({ toolName: 'write', toolCallId: 'w2', input: { path: join(external, 'new.md'), content: 'x' } }, ctx);
    assert.equal(writeAfter, undefined, 'a new file in the external repo passes once its AGENTS.md was read');
    const commitAfter = await toolCall({ toolName: 'bash', toolCallId: 'b3', input: { command: `git -C ${external} commit -m x` } }, ctx);
    assert.equal(commitAfter?.block, true, 'the commit stays blocked after the read');
    const stray = await toolCall({ toolName: 'bash', toolCallId: 'b4', input: { command: 'git commit --allow-empty -m x', cwd: external } }, ctx);
    assert.equal(stray, undefined, 'a leftover `cwd` input is not where the command runs (omp >=19.3.0): this commit is the session repo\'s (#161)');
  });
});

// ① target attribution is `path.isAbsolute`, not `startsWith('/')` (#93): a Windows absolute
// path must not be glued under the session cwd. Pure — the platform `path` is injected so the
// win32 rule runs on any host; nothing is normalized (`link/..` stays for repo-root's physical walk).
test('absolutize: Windows-style absolute paths stay absolute, relatives join with the platform separator, nothing is collapsed', () => {
  for (const abs of ['C:\\repo\\x.ts', 'C:/repo/x.ts', '\\\\srv\\share\\x.ts', 'c:\\link\\..\\x.ts']) {
    assert.equal(absolutize(abs, 'C:\\session', win32), abs, `${abs} is absolute on win32 (was treated as relative)`);
  }
  assert.equal(absolutize('src\\x.ts', 'C:\\session', win32), 'C:\\session\\src\\x.ts');
  assert.equal(absolutize('link/../x.ts', 'C:\\session', win32), 'C:\\session\\link/../x.ts', 'not normalized on win32 either');
  assert.equal(absolutize('C:\\repo\\x.ts', '/session', posix), '/session/C:\\repo\\x.ts', 'on POSIX `C:\\…` is a relative file name');
  assert.equal(absolutize('/abs/x.ts', '/session', posix), '/abs/x.ts');
  assert.equal(absolutize('link/../x.ts', '/session', posix), '/session/link/../x.ts', '`link/..` is preserved for the physical walk (r2 X3)');
  assert.equal(absolutize('link/../x.ts', '/session'), `/session${process.platform === 'win32' ? '\\' : '/'}link/../x.ts`, 'default is the host platform');
});

// repo-root on Windows (#99): `physicalResolve` used to start every walk at the POSIX root `/`
// and split on `/` only, so `C:\r\x` (one "component") became `\C:\r\x`, nothing existed, and
// `repoToplevel` returned null — both cross-repo verdicts then allowed silently (fail-open).
// Pure: `path.win32` and an in-memory fs are injected so the Windows rule runs on any host.
// The MSYS spelling (`/c/Users/…`) is deliberately NOT translated (integration contract residual).
function winFs({ dirs = [], files = [], links = {} }) {
  const d = new Set(dirs), f = new Set(files);
  const has = (p) => d.has(p) || f.has(p) || p in links;
  const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
  return {
    existsSync: has,
    statSync: (p) => { if (!has(p)) throw enoent(p); return { isDirectory: () => d.has(p) || p in links }; },
    realpathSync: { native: (p) => { if (p in links) return links[p]; if (!has(p)) throw enoent(p); return p; } },
  };
}

test('physicalResolve (win32): drive and UNC absolute paths walk from their own root, both separators split, `link\\..` is the link TARGET\'s parent', () => {
  const io = { path: win32, fs: winFs({ dirs: ['C:\\', 'C:\\r', 'C:\\r\\x', 'C:\\cwd', 'C:\\other', 'C:\\other\\target', '\\\\srv\\share\\', '\\\\srv\\share\\x'], links: { 'C:\\r\\link': 'C:\\other\\target' } }) };
  assert.equal(physicalResolve('C:\\r\\x', 'C:\\cwd', io), 'C:\\r\\x', 'was `\\C:\\r\\x` (joined under the POSIX root)');
  assert.equal(physicalResolve('C:/r/x', 'C:\\cwd', io), 'C:\\r\\x', 'forward slashes are separators on win32');
  assert.equal(physicalResolve('\\\\srv\\share\\x', 'C:\\cwd', io), '\\\\srv\\share\\x', 'a UNC root is kept whole');
  assert.equal(physicalResolve('r\\x', 'C:\\cwd', io), 'C:\\cwd\\r\\x', 'a relative path starts at the physical `from`');
  assert.equal(physicalResolve('C:\\r\\link\\..\\y', 'C:\\cwd', io), 'C:\\other\\y', '`link\\..` resolves through the link first (r2 X3), on win32 too');
  assert.equal(physicalResolve('C:\\r\\.\\x\\', 'C:\\cwd', io), 'C:\\r\\x', '`.` and empty components are skipped');
});

test('repoToplevel (win32): a Windows absolute path is attributed to the repo holding its first existing ancestor (was null → guard fail-open)', () => {
  const io = { path: win32, fs: winFs({ dirs: ['C:\\', 'C:\\r', 'C:\\r\\.git', 'C:\\r\\x', '\\\\srv\\share\\', '\\\\srv\\share\\.git', '\\\\srv\\share\\x', 'C:\\plain'], files: ['C:\\r\\x\\a.txt'] }) };
  assert.equal(repoToplevel('C:\\r\\x', io), 'C:\\r');
  assert.equal(repoToplevel('C:/r/x', io), 'C:\\r');
  assert.equal(repoToplevel('C:\\r\\x\\a.txt', io), 'C:\\r', 'a file path resolves to its repo toplevel');
  assert.equal(repoToplevel('C:\\r\\new\\deep\\file.md', io), 'C:\\r', 'a not-yet-existing file is attributed through its first existing ancestor');
  assert.equal(repoToplevel('\\\\srv\\share\\x', io), '\\\\srv\\share\\', 'UNC share root carrying .git');
  assert.equal(repoToplevel('C:\\plain\\x', io), null, 'no .git up to the drive root: not a repo (the walk stops at `C:\\`, never loops)');
});

test('physicalResolve (posix): the host default still walks from `/` and keeps `C:\\…` as one relative file name', () => {
  const io = { path: posix, fs: winFs({ dirs: ['/', '/cwd', '/cwd/C:\\r\\x', '/a', '/a/b'] }) };
  assert.equal(physicalResolve('/a/b', '/cwd', io), '/a/b');
  assert.equal(physicalResolve('C:\\r\\x', '/cwd', io), '/cwd/C:\\r\\x', 'a backslash is a legitimate POSIX file-name character');
  assert.equal(physicalResolve('/a/./b/', '/cwd', io), '/a/b');
});
