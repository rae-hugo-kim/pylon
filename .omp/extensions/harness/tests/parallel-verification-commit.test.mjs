// parallel-verification-commit.test.mjs — #172 (U2 (a) of #163): a `git commit` whose tool_call
// arrives while a verification bash call of the same message is still running is BLOCKED.
//
// omp >=19.4.2 starts every tool call of one assistant message at once. Verification results
// are recorded at the bash tool_result (backpressure-tracker / backpressure-failure-tracker),
// and backpressure-gate reads that record inside the commit's own pre-commit hook — so a
// commit sent with its verification was judged on the state from BEFORE that verification
// (measured 2026-12-18 on omp 19.7.1: a commit landed 0.6s after a test that failed at 4.3s).
// The adapter cannot decide such a commit, so it refuses it (user decision C, 2026-12-21).
//
// Handler-level: the real index.ts handlers (tests/helpers/harness-handlers.mjs) and the real
// gates against temp repos. The bash tool itself is not run: each test feeds the events in the
// order omp would deliver them. Every test loads its OWN harness instance — the in-flight set
// lives in the factory closure, one per session.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHarness, ctxFor } from './helpers/harness-handlers.mjs';
import { mkdtempReal } from './helpers/real-tmpdir.mjs';
import { readBackpressure } from '../gates/state-origin.mjs';

// Hermetic git for the fixtures and for index.ts's own spawns (they inherit process.env).
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
Object.assign(process.env, { HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

function repo(t, name = 'parallel-verify-') {
  const dir = mkdtempReal(name);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}

/** One session: its own handler instance, driven in a repo — as the main agent, or (`agent(id)`)
 *  as another agent loop that shares the session's handlers, the way an advisor's calls do. */
async function session(dir) {
  const { handlers } = await loadHarness();
  const agent = (id) => {
    const ctx = { ...ctxFor(dir), agent: { kind: id === 'main' ? 'main' : 'sub', id } };
    return {
      call: (toolCallId, command) => handlers.tool_call[0]({ toolName: 'bash', toolCallId, input: { command } }, ctx),
      result: (toolCallId, command, details = {}) =>
        handlers.tool_result[0]({ toolName: 'bash', toolCallId, input: { command }, content: [{ type: 'text', text: 'out' }], details, isError: false }, ctx),
      turnStart: () => handlers.turn_start[0]({}, ctx),
    };
  };
  return { ...agent('main'), agent };
}

const TEST = 'node --test probe-lib.test.mjs';
const COMMIT = 'git commit -m "probe: parallel"';
const HANDOFF = { async: { state: 'running', jobId: 'node-1', type: 'bash' }, timeoutSeconds: 300 };

function assertBlocked(verdict, verification) {
  assert.equal(verdict?.block, true, 'a commit beside a running verification must be blocked');
  assert.match(verdict.reason, /^HARNESS BLOCK: /);
  // The reason quotes a running line whole up to 80 characters and cuts a longer one there, closing it
  // with "..." (index.ts). `cd <temp repo> && bash other/suite.sh` is longer than that whenever TMPDIR
  // is longer than 25 characters (#186), so a line is recognised by the part the reason always carries.
  assert.ok(verdict.reason.includes(verification.slice(0, 80)), `the reason names the running verification: ${verdict.reason}`);
  assert.match(verdict.reason, /read (the|its) (verification )?result/i, 'the reason says to read the result first');
  assert.match(verdict.reason, /later message/i, 'the reason says to commit in a later message');
}

// --- AC1: blocked while the verification's result has not arrived ---------------------------

for (const { name, details, status } of [
  { name: 'failing', details: { exitCode: 1 }, status: 'FAIL' },
  { name: 'passing', details: {}, status: 'PASS' },
]) {
  test(`AC1: a commit sent beside a ${name} verification is blocked; once the result is recorded (${status}) the commit call goes through to the hook`, async (t) => {
    const dir = repo(t);
    const s = await session(dir);
    assert.equal(await s.call('v1', TEST), undefined, 'the verification itself runs');
    assertBlocked(await s.call('c1', COMMIT), TEST);
    assert.equal(readBackpressure(dir).status, null, 'nothing is recorded while the verification runs');
    await s.result('v1', TEST, details);
    assert.equal(readBackpressure(dir).status, status);
    assert.equal(await s.call('c2', COMMIT), undefined, `with ${status} on record the pre-commit hook is the judge again`);
  });
}

test('AC1: the verification is registered before its handler first awaits — a commit call 0ms behind it is blocked', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const verification = s.call('v1', TEST);          // not awaited: its gates are still being spawned
  const verdict = await s.call('c1', COMMIT);
  assertBlocked(verdict, TEST);
  assert.equal(await verification, undefined);
});

test('AC1: the verification stays in flight until its verdict is WRITTEN — a commit call racing the tool_result handler is blocked', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call('v1', TEST);
  const recording = s.result('v1', TEST, { exitCode: 1 });   // not awaited: the tracker has not written FAIL yet
  assertBlocked(await s.call('c1', COMMIT), TEST);
  await recording;
  assert.equal(readBackpressure(dir).status, 'FAIL');
  assert.equal(await s.call('c2', COMMIT), undefined);
});

test('AC1: a project-registered runner (docs/harness/verify-commands.json) is a verification too, in the repo it runs in', async (t) => {
  const dir = repo(t);
  const other = repo(t, 'parallel-verify-other-');
  for (const [root, runner] of [[dir, 'bash bench/run.sh'], [other, 'bash other/suite.sh']]) {
    mkdirSync(join(root, 'docs', 'harness'), { recursive: true });
    writeFileSync(join(root, 'docs', 'harness', 'verify-commands.json'), JSON.stringify({ test: [runner] }));
  }
  const s = await session(dir);
  await s.call('v1', 'bash bench/run.sh --quick');
  assertBlocked(await s.call('c1', COMMIT), 'bash bench/run.sh --quick');
  await s.result('v1', 'bash bench/run.sh --quick');
  assert.equal(await s.call('c2', COMMIT), undefined);
  // The registry consulted is the one of the repo the line runs in (`cd <other> &&`), as at the result.
  const elsewhere = `cd ${other} && bash other/suite.sh`;
  await s.call('v2', elsewhere);
  assertBlocked(await s.call('c3', COMMIT), elsewhere);
});

test('AC1: a 60s handoff ("running") is not the verification\'s result — commits stay blocked for the rest of that message', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call('v1', TEST);
  await s.result('v1', TEST, HANDOFF);
  assertBlocked(await s.call('c1', COMMIT), TEST);
  await s.turnStart();
  assert.equal(await s.call('c2', COMMIT), undefined, 'from the next message on it is the #40/#161 residual, not this block');
});

test('AC1: a call without a toolCallId cannot be paired with its result — it stays in flight until the next message', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call(undefined, TEST);
  await s.result(undefined, TEST, { exitCode: 1 });
  assertBlocked(await s.call('c1', COMMIT), TEST);
  await s.turnStart();
  assert.equal(await s.call('c2', COMMIT), undefined);
});

// --- AC2: what must NOT be blocked ---------------------------------------------------------

test('AC2: bash calls that are not verifications do not block a commit sent beside them', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const others = ['sleep 5', 'git status --short', 'echo "npm test"', 'grep -rn "node --test" docs', 'node scripts/build-index.mjs', 'ls -la'];
  for (const [i, command] of others.entries()) assert.equal(await s.call(`n${i}`, command), undefined);
  assert.equal(await s.call('c1', COMMIT), undefined);
});

test('AC2: git commands that are not commits run beside a running verification', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call('v1', TEST);
  const notCommits = ['git status --short', 'git add -A', 'git diff --stat', 'git log --oneline --grep=commit -3', 'git show HEAD:commit.txt',
    'git stash list', 'echo "git commit -m x"', 'npm test'];
  for (const [i, command] of notCommits.entries()) {
    assert.equal(await s.call(`g${i}`, command), undefined, `${command} must not be blocked`);
  }
});

test('AC2: one bash call holding the verification AND the commit is serial inside the shell — not blocked by itself', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const both = `${TEST} && ${COMMIT}`;
  assert.equal(await s.call('b1', both), undefined);
  // …but it is a running verification for any OTHER commit call of the message.
  assertBlocked(await s.call('c1', COMMIT), both);
  await s.result('b1', both, { exitCode: 1 });
  assert.equal(await s.call('c2', COMMIT), undefined);
});

test('AC2: a verification whose result never comes (denied, blocked by a later handler, interrupted) is released at the next message', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call('v1', TEST);
  await s.turnStart();
  assert.equal(await s.call('c1', COMMIT), undefined);
});

test('AC2: a verification call the harness itself refuses never runs — it is not in flight, not even while its own handler is still running', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const tripped = s.call('v1', `${TEST} && git commit --no-verify -m x`);   // not awaited: refused by the tripwire
  assert.equal(await s.call('c1', COMMIT), undefined, 'a call that is going to be refused holds no commit');
  assert.equal((await tripped)?.block, true, 'the bypass tripwire blocks this call');
  // The same for a verification+commit line refused because another verification was running.
  await s.call('v2', TEST);
  assertBlocked(await s.call('b1', `npm test && ${COMMIT}`), TEST);
  await s.result('v2', TEST);
  assert.equal(await s.call('c2', COMMIT), undefined, 'the refused line left nothing in flight');
});

test('AC2: a commit that declares a hook bypass gets the tripwire\'s reason, not "commit in a later message"', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  await s.call('v1', TEST);
  const verdict = await s.call('c1', 'git commit --no-verify -m x');
  assert.equal(verdict?.block, true);
  assert.match(verdict.reason, /not an agent-available action/);
  assert.doesNotMatch(verdict.reason, /later message/i);
});

test('AC2: a commit that comes FIRST in the message is judged as serial execution would judge it — not blocked; later commits are', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const first = s.call('c1', COMMIT);               // not awaited: its HEAD snapshot is still being taken
  assert.equal(await s.call('v1', TEST), undefined);
  assert.equal(await first, undefined, 'no verification was running when this commit call arrived');
  assertBlocked(await s.call('c2', COMMIT), TEST);
});

test('AC2: another agent loop on the same handlers (an advisor) has its own in-flight set — no block, no release, no reset across loops', async (t) => {
  const dir = repo(t);
  const s = await session(dir);
  const advisor = s.agent('advisor');
  await advisor.call('x1', TEST);
  assert.equal(await s.call('c1', COMMIT), undefined, 'the advisor\'s verification is not a call of this message');
  // The same toolCallId in both loops: the advisor's result and turn must not free the main loop's entry.
  await s.call('x1', TEST);
  await advisor.result('x1', TEST, { exitCode: 1 });
  assertBlocked(await s.call('c2', COMMIT), TEST);
  await advisor.turnStart();
  assertBlocked(await s.call('c3', COMMIT), TEST);
  await s.result('x1', TEST, { exitCode: 1 });
  assert.equal(await s.call('c4', COMMIT), undefined);
});

test('AC2: another session\'s running verification (a subagent, a second factory binding) does not block this session\'s commit', async (t) => {
  const dir = repo(t);
  const [a, b] = [await session(dir), await session(dir)];
  await a.call('v1', TEST);
  assert.equal(await b.call('c1', COMMIT), undefined);
  assertBlocked(await a.call('c2', COMMIT), TEST);
});
