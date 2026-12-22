// commit-landed-handlers.test.mjs — #48-5/6 + #22, exercised through the CAPTURED index.ts
// handlers (tests/helpers/harness-handlers.mjs) against real temp repos, with the real gates
// spawned: a `git commit` tool_call snapshots the target repo's HEAD, and the tool_result is
// judged by whether that repo GAINED a commit — not by the shell exit code.
//
// The bash tool itself is not run: each test performs (or withholds) the git action between
// the two handler calls, exactly as the tool would, then feeds the result event.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHarness, ctxFor } from './helpers/harness-handlers.mjs';
import { fromBreadcrumb } from '../gh-loop-detect.mjs';

const { handlers } = await loadHarness();
const toolCall = handlers.tool_call[0];
const toolResult = handlers.tool_result[0];
assert.ok(toolCall && toolResult, 'index.ts must register tool_call and tool_result');

// Hermetic git for BOTH the fixtures and index.ts's own spawns (they inherit process.env): no
// user/system config (commit.gpgSign, core.hooksPath, core.abbrev, log.showSignature, …) can leak in.
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
const ENV = process.env;
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

function repo(root, name) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
async function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'landed-'));
  try { return await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
function breadcrumbs(cwd) {
  const f = join(cwd, '.omp', 'harness-state', 'session-log.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf-8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
}
let seq = 0;
async function drive({ cwd, command, act, exitCode, output }) {
  const toolCallId = `call-${++seq}`;
  const ctx = ctxFor(cwd);
  const block = await toolCall({ toolName: 'bash', toolCallId, input: { command } }, ctx);
  assert.equal(block, undefined, 'the commit call itself must not be blocked');
  if (act) act();
  const details = exitCode === undefined ? {} : { exitCode };
  // `output` (#173): what the tool printed — a string, or a function read AFTER `act` ran.
  const text = typeof output === 'function' ? output() : (output ?? 'out');
  const patch = await toolResult({ toolName: 'bash', toolCallId, input: { command }, content: [{ type: 'text', text }], details, isError: false }, ctx);
  const noteText = patch?.content?.map((c) => c.text ?? '').join('\n') ?? '';
  const last = breadcrumbs(cwd).filter((e) => e.kind === 'commit').at(-1);
  return { note: /cycle boundary/.test(noteText), last, text: noteText };
}

test('(a) blocked commit with a masked exit (`| tail`, exit 0, HEAD unchanged) -> no note, breadcrumb BLOCKED without hash', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const { note, last } = await drive({ cwd: a, command: 'git commit -m x 2>&1 | tail -1' });
    assert.equal(note, false);
    assert.deepEqual({ kind: last.kind, result: last.result, hash: last.hash }, { kind: 'commit', result: 'BLOCKED', hash: undefined });
  });
});

test('(b) `git -C other commit` that lands -> note + the OTHER repo\'s new hash, session HEAD untouched (#22)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const b = repo(root, 'B');
    const sessionHead = git(a, 'rev-parse', '--short', 'HEAD');
    const cmd = `git -C ${b} commit --allow-empty -m second`;
    const { note, last } = await drive({ cwd: a, command: cmd, act: () => git(b, 'commit', '-q', '--allow-empty', '-m', 'second') });
    assert.equal(note, true);
    assert.equal(last.hash, git(b, 'rev-parse', '--short', 'HEAD'));
    assert.notEqual(last.hash, sessionHead);
    assert.equal(git(a, 'rev-parse', '--short', 'HEAD'), sessionHead);
  });
});

test('(c) plain commit in the session repo that lands -> note + new hash (unchanged happy path)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m x', act: () => git(a, 'commit', '-q', '--allow-empty', '-m', 'x') });
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
    assert.equal(last.result, undefined);
  });
});

test('(d) HEAD moved but no commit gained (`reset --hard HEAD~1` beside a blocked commit) -> BLOCKED, no note', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'two');
    const { note, last } = await drive({ cwd: a, command: 'git reset --hard HEAD~1 && git commit -m x', act: () => git(a, 'reset', '-q', '--hard', 'HEAD~1'), exitCode: 1 });
    assert.equal(note, false);
    assert.equal(last.result, 'BLOCKED');
    assert.equal(last.hash, undefined);
  });
});

test('(e) --amend replaces HEAD (parent unchanged) -> still counts as a landed commit', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    writeFileSync(join(a, 'f'), '1');
    git(a, 'add', 'f');
    git(a, 'commit', '-q', '-m', 'one');
    const { note, last } = await drive({ cwd: a, command: 'git commit --amend --no-edit', act: () => git(a, 'commit', '-q', '--amend', '--no-edit', '--allow-empty', '-m', 'one-amended') });
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(f) no single target (commits into two repos in one call) -> no snapshot: exit code decides the note, breadcrumb never guesses a hash', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const b = repo(root, 'B');
    const both = `git commit --allow-empty -m x && git -C ${b} commit --allow-empty -m x`;
    const ok = await drive({ cwd: a, command: both, act: () => { git(a, 'commit', '-q', '--allow-empty', '-m', 'x'); git(b, 'commit', '-q', '--allow-empty', '-m', 'x'); } });
    assert.equal(ok.note, true, 'exit 0 fallback keeps the note');
    assert.equal(ok.last.result, 'UNVERIFIED');
    assert.equal(ok.last.hash, undefined, 'neither repo\'s HEAD is attributed to a call that names two (#22)');
    const failed = await drive({ cwd: a, command: both, exitCode: 1 });
    assert.equal(failed.note, false);
    assert.equal(failed.last.result, 'FAIL');
  });
});

test('(f2) `cd B && git commit` is judged in B (#111 F8): a landed commit carries B\'s hash, a masked block is BLOCKED', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const b = repo(root, 'B');
    const sessionHead = git(a, 'rev-parse', '--short', 'HEAD');
    const ok = await drive({ cwd: a, command: `cd ${b} && git commit --allow-empty -m x`, act: () => git(b, 'commit', '-q', '--allow-empty', '-m', 'x') });
    assert.equal(ok.note, true);
    assert.equal(ok.last.hash, git(b, 'rev-parse', '--short', 'HEAD'));
    assert.notEqual(ok.last.hash, sessionHead);
    const masked = await drive({ cwd: a, command: `cd ${b}; git commit -m x 2>&1 | tail -1` });
    assert.equal(masked.note, false, 'exit 0 must not read as a landed commit');
    assert.deepEqual({ result: masked.last.result, hash: masked.last.hash }, { result: 'BLOCKED', hash: undefined });
  });
});

test('(g) a 60s-handoff result (details.async.state "running") drops the snapshot and records PENDING', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const ctx = ctxFor(a);
    const toolCallId = 'bg-1';
    await toolCall({ toolName: 'bash', toolCallId, input: { command: 'git commit -m x' } }, ctx);
    const patch = await toolResult({ toolName: 'bash', toolCallId, input: { command: 'git commit -m x' }, content: [], details: { async: { state: 'running', jobId: 'git-1', type: 'bash' }, timeoutSeconds: 300 }, isError: false }, ctx);
    assert.equal(patch, undefined);
    assert.equal(breadcrumbs(a).at(-1).result, 'PENDING');
  });
});

test('(h) HEAD moved FORWARD without a commit (checkout to a branch with unique commits) beside a blocked commit -> BLOCKED (reflog action is checkout)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'checkout', '-q', '-b', 'feature');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'on-feature');
    git(a, 'checkout', '-q', 'main');
    const { note, last } = await drive({ cwd: a, command: 'git checkout feature && git commit -m x', act: () => git(a, 'checkout', '-q', 'feature'), exitCode: 1 });
    assert.equal(note, false);
    assert.equal(last.result, 'BLOCKED');
  });
});

test('(i) commit that lands right after a pull/merge in the same call -> landed with the COMMIT hash (newest reflog action is commit)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'checkout', '-q', '-b', 'side');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'side');
    git(a, 'checkout', '-q', 'main');
    const { note, last } = await drive({ cwd: a, command: 'git merge side && git commit --allow-empty -m after', act: () => { git(a, 'merge', '-q', 'side'); git(a, 'commit', '-q', '--allow-empty', '-m', 'after'); } });
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(j) first commit on an unborn HEAD -> landed', async () => {
  await withRoot(async (root) => {
    const a = join(root, 'fresh');
    mkdirSync(a);
    git(a, 'init', '-q', '-b', 'main');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m root', act: () => git(a, 'commit', '-q', '--allow-empty', '-m', 'root') });
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(k) landed commit followed by a non-commit HEAD move in the same call (commit && checkout -b) -> still landed with the commit hash', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    let committed;
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m x && git checkout -b next', act: () => { git(a, 'commit', '-q', '--allow-empty', '-m', 'x'); committed = git(a, 'rev-parse', '--short', 'HEAD'); git(a, 'checkout', '-q', '-b', 'next'); } });
    assert.equal(note, true);
    assert.equal(last.hash, committed);
  });
});

test('(l) repo without any reflog (core.logAllRefUpdates=false from init) -> ancestry fallback lands a real commit; a no-op is UNKNOWN (exit code decides), never a guessed hash', async () => {
  await withRoot(async (root) => {
    const a = join(root, 'nolog');
    mkdirSync(a);
    git(a, 'init', '-q', '-b', 'main');
    git(a, 'config', 'core.logAllRefUpdates', 'false');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'init');
    assert.equal(existsSync(join(a, '.git', 'logs')), false, 'fixture must have no reflog');
    const ok = await drive({ cwd: a, command: 'git commit --allow-empty -m x', act: () => git(a, 'commit', '-q', '--allow-empty', '-m', 'x') });
    assert.equal(ok.note, true);
    assert.equal(ok.last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
    const noop = await drive({ cwd: a, command: 'git commit -m x 2>&1 | tail -1' });
    assert.equal(noop.note, true, 'without a log a no-op and commit+undo look alike: exit-code fallback');
    assert.equal(noop.last.result, 'UNVERIFIED');
    assert.equal(noop.last.hash, undefined);
  });
});

test('(m) log.showSignature=true with a REALLY signed commit (ssh) does not corrupt the reflog parse', async (t) => {
  if (spawnSync('ssh-keygen', ['-h']).error) return t.skip('ssh-keygen not available');
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const key = join(root, 'key');
    spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { env: ENV });
    writeFileSync(join(root, 'signers'), 't@x ' + readFileSync(key + '.pub', 'utf-8'));
    git(a, 'config', 'gpg.format', 'ssh');
    git(a, 'config', 'user.signingkey', key + '.pub');
    git(a, 'config', 'gpg.ssh.allowedSignersFile', join(root, 'signers'));
    git(a, 'config', 'log.showSignature', 'true');
    git(a, 'config', 'commit.gpgSign', 'true');
    // Sanity: the signature really prints without --no-show-signature.
    git(a, 'commit', '-q', '--allow-empty', '-m', 'signed-base');
    assert.match(git(a, 'log', '-1', '--format=%H'), /Good "git" signature|signature/i, 'fixture must actually be signed (showSignature output present)');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m x', act: () => git(a, 'commit', '-q', '--allow-empty', '-m', 'x') });
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(n) reflog expiry DURING the call (auto-gc style: older entries dropped) still lands the commit', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'two');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'three');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m x', act: () => {
      git(a, 'commit', '-q', '--allow-empty', '-m', 'x');
      // Expire everything but the newest entry (what gc does to entries past reflogExpire).
      git(a, 'reflog', 'expire', '--expire=now', '--expire-unreachable=now', 'HEAD');
      git(a, 'reflog', 'expire', '--expire=now', 'HEAD'); // idempotent; leaves the commit entry when git keeps the tip
    } });
    const tip = git(a, 'rev-parse', '--short', 'HEAD');
    // Depending on git version the expiry may keep 0 or 1 entries: 1 -> anchored-less commit found
    // -> landed; 0 -> unknown (exit-code fallback, note kept). Never BLOCKED.
    assert.notEqual(last.result, 'BLOCKED');
    assert.equal(note, true);
    if (last.hash !== undefined) assert.equal(last.hash, tip);
  });
});

test('(o) commit then checkout --orphan (HEAD unborn at result) -> still landed: logs/HEAD keeps the commit line', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    let committed;
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m x && git checkout --orphan o', act: () => { git(a, 'commit', '-q', '--allow-empty', '-m', 'x'); committed = git(a, 'rev-parse', '--short', 'HEAD'); git(a, 'checkout', '-q', '--orphan', 'o'); } });
    assert.equal(note, true);
    assert.equal(last.hash, committed);
  });
});

test('(q) a prior orphan checkout left logs/HEAD behind: a later blocked commit on a born branch is BLOCKED, not the stale root hash (round-5 M3)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'checkout', '-q', '--orphan', 'gh-pages');
    git(a, 'checkout', '-q', 'main');
    const { note, last } = await drive({ cwd: a, command: 'git commit -m blocked', exitCode: 1 });
    assert.equal(note, false);
    assert.equal(last.result, 'BLOCKED');
  });
});

test('(r) duplicate reflog identities (switch a -> b -> a within a second) beside a landed commit -> landed with the commit hash (round-5 high)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    git(a, 'checkout', '-q', '-b', 'docs');
    git(a, 'checkout', '-q', 'main');
    let committed;
    const { note, last } = await drive({ cwd: a, command: 'git switch docs && git commit --allow-empty -m x && git switch main', act: () => {
      git(a, 'switch', '-q', 'docs'); git(a, 'commit', '-q', '--allow-empty', '-m', 'x'); committed = git(a, 'rev-parse', '--short', 'HEAD'); git(a, 'switch', '-q', 'main');
    } });
    assert.equal(note, true);
    assert.equal(last.hash, committed);
  });
});

test('(s) snapshot lines expired under us while an OLDER reachable commit line survives -> a blocked commit is NOT landed (round-5 M2)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    // Backdated history: an old reachable commit line that expiry keeps, then a newer side commit
    // + checkout back that expire-unreachable drops (git drops the checkout line too).
    const old = { ...ENV, GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' };
    const gitOld = (...args) => execFileSync('git', args, { cwd: a, env: old, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    gitOld('commit', '-q', '--allow-empty', '-m', 'old-main');
    gitOld('checkout', '-q', '-b', 'side');
    gitOld('commit', '-q', '--allow-empty', '-m', 'old-side');
    gitOld('checkout', '-q', 'main');
    const { note, last } = await drive({ cwd: a, command: 'git branch -D side && git gc && git commit -m blocked', exitCode: 1, act: () => {
      git(a, 'branch', '-q', '-D', 'side');
      git(a, 'reflog', 'expire', '--expire-unreachable=now', 'HEAD');
    } });
    assert.equal(note, false);
    assert.equal(last.hash, undefined, 'no historical hash may be attributed');
    assert.ok(last.result === 'BLOCKED' || last.result === 'FAIL', String(last.result));
  });
});


test('(p) leftover `cwd` / `async` inputs neither retarget nor skip the snapshot: the commit is judged in the session repo (#161)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const b = repo(root, 'B');
    const ctx = ctxFor(a);
    const toolCallId = 'stray-1';
    // omp >=19.4.10 passes unknown input keys through to the event and runs the command in the
    // session directory (measured 2026-12-17 on 19.6.0 with `cwd: "/tmp"`, `async: "true"` — the
    // model sent a string; the reader this test guards against keyed on the boolean `true`).
    const input = { command: 'git commit --allow-empty -m x', cwd: b, async: true };
    await toolCall({ toolName: 'bash', toolCallId, input }, ctx);
    git(a, 'commit', '-q', '--allow-empty', '-m', 'x');
    await toolResult({ toolName: 'bash', toolCallId, input, content: [], details: {}, isError: false }, ctx);
    const last = breadcrumbs(a).filter((e) => e.kind === 'commit').at(-1);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(t) git failing at SNAPSHOT time -> no snapshot: exit code decides, never a guessed verdict (round-4 M2, snapshot side)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const shim = join(root, 'shim');
    mkdirSync(shim);
    writeFileSync(join(shim, 'git'), '#!/bin/sh\nexit 128\n', { mode: 0o755 });
    const ctx = ctxFor(a);
    const toolCallId = 'shim-1';
    const savedPath = process.env.PATH;
    process.env.PATH = `${shim}:${savedPath}`;
    try {
      await toolCall({ toolName: 'bash', toolCallId, input: { command: 'git checkout feature && git commit -m x' } }, ctx);
    } finally { process.env.PATH = savedPath; }
    git(a, 'checkout', '-q', '-b', 'feature');
    git(a, 'commit', '-q', '--allow-empty', '-m', 'on-feature');
    const patch = await toolResult({ toolName: 'bash', toolCallId, input: { command: 'git checkout feature && git commit -m x' }, content: [], details: { exitCode: 1 }, isError: false }, ctx);
    assert.equal(patch, undefined, 'exit 1 fallback: no note');
    const last = breadcrumbs(a).filter((e) => e.kind === 'commit').at(-1);
    assert.equal(last.result, 'FAIL');
    assert.equal(last.hash, undefined);
  });
});

test('(u) first commit in a repo that keeps NO reflog (unborn, no logs/HEAD before or after) -> landed via ancestry, not BLOCKED (round-6 M1)', async () => {
  await withRoot(async (root) => {
    const a = join(root, 'nolog');
    mkdirSync(a);
    git(a, 'init', '-q', '-b', 'main');
    git(a, 'config', 'core.logAllRefUpdates', 'false');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m root', act: () => git(a, 'commit', '-q', '--allow-empty', '-m', 'root') });
    assert.equal(existsSync(join(a, '.git', 'logs', 'HEAD')), false, 'fixture must still have no reflog');
    assert.equal(note, true);
    assert.equal(last.hash, git(a, 'rev-parse', '--short', 'HEAD'));
  });
});

test('(v) a byte-identical commit line re-created in the same call (reset + re-commit reproducing the same oid) -> landed (multiset, round-6 M2)', async () => {
  await withRoot(async (root) => {
    const a = repo(root, 'A');
    const pinned = { ...ENV, GIT_AUTHOR_DATE: '2030-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' };
    const gitPinned = (...args) => execFileSync('git', args, { cwd: a, env: pinned, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    gitPinned('commit', '-q', '--allow-empty', '-m', 'same');
    const oid = git(a, 'rev-parse', '--short', 'HEAD');
    git(a, 'reset', '-q', '--hard', 'HEAD~1');
    const before = readFileSync(join(a, '.git', 'logs', 'HEAD'), 'utf-8');
    const { note, last } = await drive({ cwd: a, command: 'git commit --allow-empty -m same', act: () => {
      gitPinned('commit', '-q', '--allow-empty', '-m', 'same');
    } });
    const after = readFileSync(join(a, '.git', 'logs', 'HEAD'), 'utf-8');
    assert.equal(git(a, 'rev-parse', '--short', 'HEAD'), oid, 'fixture must reproduce the identical oid');
    assert.ok(after.length > before.length, 'a new (byte-identical) commit line was appended');
    assert.equal(note, true);
    assert.equal(last.hash, oid);
  });
});

// ---- #173 (decision D): a commit that landed somewhere the command line does not name ----
//
// An approved `.envrc` (omp >= 19.3.0 direnv preflight) can hand `git` a GIT_DIR / GIT_WORK_TREE
// the call's `event.input` never shows: a plain `git commit` in session repo S then lands in
// another repo E, S records nothing, and the breadcrumb used to say BLOCKED (#163 U4). Evidence
// that a commit WAS made is narrow on purpose (user decision 2026-12-22): the summary line
// `git commit` prints, with a hash the watched repo does not have, while that repo's HEAD is
// where the call found it. Everything else stays BLOCKED — a hook-blocked commit behind
// `|| true` / `; echo` prints no such line.

// Every hash a #173 fixture prints is the same on every run (pinned dates, fixed identity):
// COMMIT_SUMMARY_RE reads no all-decimal token as a hash — 1 abbreviated hash in 27 — so a
// fixture with today's timestamp would fail that often. `commitLoud` asserts the letter: a git
// that hashes differently fails there, by name, not somewhere below.
const FIXED = { ...ENV, GIT_AUTHOR_DATE: '2026-12-22T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-22T00:00:00Z' };
const gitFixed = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: FIXED, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
function fixedRepo(root, name, born = true) {
  const dir = join(root, name);
  mkdirSync(dir);
  gitFixed(dir, 'init', '-q', '-b', 'main');
  if (born) gitFixed(dir, 'commit', '-q', '--allow-empty', '-m', `init ${name}`);
  return dir;
}
/** Run a real commit in `dir` and return what git printed (the summary line included). */
function commitLoud(dir, ...args) {
  const printed = gitFixed(dir, 'commit', ...args);
  assert.match(git(dir, 'rev-parse', '--short', 'HEAD'), /[a-f]/, 'fixture: this pinned commit must abbreviate to a hash with a hex letter — change its message');
  return printed;
}

test('#173 AC2: plain `git commit` whose commit lands in ANOTHER repo (summary line printed, session HEAD unchanged) -> breadcrumb ELSEWHERE + HARNESS WARNING, no cycle note', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const e = fixedRepo(root, 'E');
    const sessionHead = git(s, 'rev-parse', 'HEAD');
    let printed;
    const r = await drive({ cwd: s, command: 'git commit -m "probe: u4 plain commit"',
      act: () => { printed = commitLoud(e, '--allow-empty', '-m', 'probe: u4 plain commit'); }, output: () => printed });
    const landedIn = git(e, 'rev-parse', '--short', 'HEAD');
    assert.match(printed, new RegExp(`^\\[main ${landedIn}\\] probe: u4 plain commit`), 'fixture: git really printed its summary line');
    assert.equal(git(s, 'rev-parse', 'HEAD'), sessionHead);
    assert.deepEqual({ kind: r.last.kind, result: r.last.result, printed: r.last.printed, hash: r.last.hash },
      { kind: 'commit', result: 'ELSEWHERE', printed: landedIn, hash: undefined }, 'not BLOCKED, and never attributed to the session repo as its own hash');
    assert.match(r.text, /HARNESS WARNING: /);
    assert.ok(r.text.includes(landedIn) && r.text.includes(s), r.text);
    assert.ok(r.text.startsWith(printed), 'the warning is appended, the tool output is kept');
    assert.equal(r.note, false, 'the session repo gained no commit: no cycle-boundary note');
    assert.deepEqual(fromBreadcrumb([r.last]), [], 'a commit that landed is not a failed commit for gh-loop-detect');
  });
});

test('#173 AC2: the summary-line shapes git prints (root commit, detached HEAD, amend, a subject with brackets) are all evidence', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const fresh = fixedRepo(root, 'fresh', false);
    const e = fixedRepo(root, 'E');
    const shapes = [
      ['root commit', () => commitLoud(fresh, '--allow-empty', '-m', 'root'), fresh, /^\[main \(root-commit\) [0-9a-f]+\] root/],
      ['bracketed subject', () => commitLoud(e, '--allow-empty', '-m', '[wip] x [1234567] y'), e, /^\[main [0-9a-f]+\] \[wip\]/],
      ['amend', () => commitLoud(e, '--allow-empty', '--amend', '-m', 'amended'), e, /^\[main [0-9a-f]+\] amended/],
      ['detached HEAD', () => { git(e, 'checkout', '-q', '--detach'); return commitLoud(e, '--allow-empty', '-m', 'loose'); }, e, /^\[detached HEAD [0-9a-f]+\] loose/],
    ];
    for (const [name, run, where, shape] of shapes) {
      let printed;
      const r = await drive({ cwd: s, command: 'git commit -m x', act: () => { printed = run(); }, output: () => printed });
      assert.match(printed, shape, `${name}: fixture shape`);
      assert.equal(r.last.result, 'ELSEWHERE', name);
      assert.equal(r.last.printed, git(where, 'rev-parse', '--short', 'HEAD'), name);
    }
  });
});

test('#173 AC3: a hook-blocked commit behind `|| true` / `; echo` (exit 0, no summary line) stays BLOCKED and gh-loop-detect still reports it', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const hookSaid = 'HARNESS BLOCK: 2 unchecked acceptance criteria\n  - [ ] AC1 first\n[exit 2 from .githooks/pre-commit]\n';
    for (const [command, output] of [
      ['git commit -m x || true', hookSaid],
      ['git commit -m x; echo done', `${hookSaid}done\n`],
      ['git commit -m x 2>&1 | tail -1', '[exit 2 from .githooks/pre-commit]\n'],
      ['git commit -q -m x || true', ''],
    ]) {
      const r = await drive({ cwd: s, command, output });
      assert.deepEqual({ result: r.last.result, printed: r.last.printed, hash: r.last.hash }, { result: 'BLOCKED', printed: undefined, hash: undefined }, command);
      assert.doesNotMatch(r.text, /HARNESS WARNING/, command);
      assert.equal(r.note, false, command);
      const findings = fromBreadcrumb([r.last]);
      assert.equal(findings.length, 1, command);
      assert.match(findings[0].title, /^Commit failed: git commit/, command);
    }
  });
});

test('#173 AC3: a summary line is evidence only for a hash the watched repo does NOT have', async () => {
  await withRoot(async (root) => {
    const s = fixedRepo(root, 'S');
    // `git commit -m x || true; git cherry-pick …`: the blocked commit is followed by another
    // commit-creating command of the SAME repo — its summary line names an object S holds.
    let printed;
    const own = await drive({ cwd: s, command: 'git commit -m x || true; git cherry-pick side', act: () => {
      const oid = gitFixed(s, 'commit-tree', '-m', 'picked', '-p', 'HEAD', git(s, 'rev-parse', 'HEAD^{tree}')).trim();
      assert.match(oid.slice(0, 7), /[a-f]/, 'fixture: an all-decimal abbreviation would be rejected before the lookup this test is about');
      printed = `[main ${oid.slice(0, 7)}] picked\n`;
    }, output: () => printed });
    assert.equal(own.last.result, 'BLOCKED');
    assert.doesNotMatch(own.text, /HARNESS WARNING/);

    // Bracketed lines that are not a commit summary: too short to be an abbreviated hash (with
    // or without a hex letter), not hex, not at the start of a line, a prefix that would have
    // to run across a line terminator (`\r`, U+2028, U+2029 — review r2) — and a DECIMAL token of any
    // length: a pid, a date or a counter in a hook's log line reads exactly like an
    // all-decimal hash (review r1).
    for (const output of ['[pid 1234] hook started\n', '[check bad] failed\n', '[main 1a2b3c] six digits\n', '[main zzzzzzz] not hex\n',
      'see [main 1a2b3c4d] above\n', '[1a2b3c4d]\n', '[progress 12%\r 1a2b3c4] x\n', '[a\u2028 1a2b3c4] x\n', '[a\u2029 1a2b3c4] x\n',
      '[pid 1234567] hook started\n', '[lint 1234567] validation failed\n', '[INFO 20261222] gate ran\n']) {
      const r = await drive({ cwd: s, command: 'git commit -m x || true', output });
      assert.equal(r.last.result, 'BLOCKED', JSON.stringify(output));
      assert.equal(fromBreadcrumb([r.last]).length, 1, JSON.stringify(output));
    }
  });
});

test('#173 AC3 (review r1): a call that did not exit 0 is never ELSEWHERE, whatever its output shows', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const e = fixedRepo(root, 'E');
    // A commit really made in E, in a call that then fails (`git commit … && npm test`), and a
    // hook that prints a summary-shaped line before blocking with exit 1: failed commits first.
    let printed;
    const failed = await drive({ cwd: s, command: 'git commit -m x && npm test', exitCode: 1,
      act: () => { printed = commitLoud(e, '--allow-empty', '-m', 'x'); }, output: () => printed });
    assert.equal(failed.last.result, 'BLOCKED');
    assert.doesNotMatch(failed.text, /HARNESS WARNING/);
    const hook = await drive({ cwd: s, command: 'git commit -m x', exitCode: 1, output: '[lint 1a2b3c4] validation failed\n' });
    assert.equal(hook.last.result, 'BLOCKED');
    assert.equal(fromBreadcrumb([hook.last]).length, 1);
  });
});

test('#173 (review r1): exactly ONE summary line is evidence — two do not say which commit is this call\'s; lines around it do not matter', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const e = fixedRepo(root, 'E');
    const f = fixedRepo(root, 'F');
    let printed;
    const two = await drive({ cwd: s, command: 'git commit -m x || true; git -C other cherry-pick y',
      act: () => { printed = commitLoud(e, '--allow-empty', '-m', 'x') + commitLoud(f, '--allow-empty', '-m', 'y'); }, output: () => printed });
    assert.equal((printed.match(/^\[main [0-9a-f]+\] /gm) ?? []).length, 2, 'fixture: two real summary lines');
    assert.equal(two.last.result, 'BLOCKED');

    // The one summary line sits below a hook's own output (and a decimal-token log line).
    const below = await drive({ cwd: s, command: 'git commit -m x',
      act: () => { printed = `HARNESS WARNING: No build/test verification recorded.\n[pid 1234567] hook done\n${commitLoud(e, '--allow-empty', '-m', 'x')}`; }, output: () => printed });
    assert.deepEqual({ result: below.last.result, printed: below.last.printed }, { result: 'ELSEWHERE', printed: git(e, 'rev-parse', '--short', 'HEAD') });
  });
});

test('#173 (review r1): a hash lookup git cannot answer is not "absent" -> BLOCKED', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const e = fixedRepo(root, 'E');
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { env: ENV }).toString().trim();
    const shim = join(root, 'shim');
    mkdirSync(shim);
    writeFileSync(join(shim, 'git'), `#!/bin/sh\ncase " $* " in *" --disambiguate="*) exit 128;; esac\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const ctx = ctxFor(s);
    const toolCallId = 'lookup-1';
    const input = { command: 'git commit -m x' };
    await toolCall({ toolName: 'bash', toolCallId, input }, ctx);
    const printed = commitLoud(e, '--allow-empty', '-m', 'x');
    const savedPath = process.env.PATH;
    process.env.PATH = `${shim}:${savedPath}`;
    let patch;
    try {
      patch = await toolResult({ toolName: 'bash', toolCallId, input, content: [{ type: 'text', text: printed }], details: {}, isError: false }, ctx);
    } finally { process.env.PATH = savedPath; }
    assert.equal(patch, undefined, 'no warning appended');
    assert.equal(breadcrumbs(s).filter((x) => x.kind === 'commit').at(-1).result, 'BLOCKED');
  });
});

test('#173: the watched repo\'s HEAD moved without a commit (`reset` beside the commit) -> BLOCKED even with a foreign summary line', async () => {
  await withRoot(async (root) => {
    const s = repo(root, 'S');
    const e = fixedRepo(root, 'E');
    git(s, 'commit', '-q', '--allow-empty', '-m', 'two');
    let printed;
    const r = await drive({ cwd: s, command: 'git reset --hard HEAD~1 && git commit -m x', act: () => {
      git(s, 'reset', '-q', '--hard', 'HEAD~1');
      printed = commitLoud(e, '--allow-empty', '-m', 'x');
    }, output: () => printed });
    assert.equal(r.last.result, 'BLOCKED', 'the decision asks for an UNCHANGED session HEAD');
    assert.doesNotMatch(r.text, /HARNESS WARNING/);
  });
});

test('#173: a commit the watched repo DID record is landed as before, whatever else the output shows', async () => {
  await withRoot(async (root) => {
    const s = fixedRepo(root, 'S');
    let printed;
    // (No hex letter is needed here: a commit the watched repo records is read off its reflog.)
    const r = await drive({ cwd: s, command: 'git commit --allow-empty -m x', act: () => { printed = gitFixed(s, 'commit', '--allow-empty', '-m', 'x'); }, output: () => printed });
    assert.equal(r.note, true);
    assert.deepEqual({ result: r.last.result, hash: r.last.hash, printed: r.last.printed }, { result: undefined, hash: git(s, 'rev-parse', '--short', 'HEAD'), printed: undefined });
    assert.doesNotMatch(r.text, /HARNESS WARNING/);
  });
});

test('#173: the same rule where the single-cwd model watched the wrong repo (`cd B | cat; git commit` commits in the session repo) -> ELSEWHERE, no longer BLOCKED', async () => {
  await withRoot(async (root) => {
    const s = fixedRepo(root, 'S');
    const b = repo(root, 'B');
    // The pipeline's `cd` runs in a subshell: bash commits in S while the model follows it to B.
    let printed;
    const r = await drive({ cwd: s, command: `cd ${b} | cat; git commit --allow-empty -m x`, act: () => { printed = commitLoud(s, '--allow-empty', '-m', 'x'); }, output: () => printed });
    assert.deepEqual({ result: r.last.result, printed: r.last.printed, hash: r.last.hash }, { result: 'ELSEWHERE', printed: git(s, 'rev-parse', '--short', 'HEAD'), hash: undefined });
    assert.ok(r.text.includes(`but ${b} — the repository its command line targets`), r.text);
    assert.equal(r.note, false, 'the watched repo gained nothing: still no cycle-boundary note');
  });
});
