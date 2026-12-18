// async-bash-wiring.test.mjs — bash results that return before the run they started is over (#40, #161).
//
// omp >=19.4.10 has two such results (measured 2026-12-12 on omp 19.5.1 for #161 and again
// 2026-12-17 on 19.6.0, `omp -p --no-session` with a capturing extension; the fixtures below
// are those captures, `trace` shortened):
//   - 60-second foreground window: a run still going after 60s is handed to the job manager.
//     The tool_result is `details.async.state: "running"`, isError false, no exitCode; the
//     job's outcome arrives later as a follow-up, never as a tool_result. It carries NO
//     verdict — routing it to a backpressure tracker recorded a failing `node --test` as PASS
//     and cleared backpressure-last-fail (#40).
//   - `cmd &`: the line returns at once with `details.backgroundJobs[]` — no `details.async`,
//     isError false, no exitCode. It takes the ordinary result path, where neither tracker
//     records it: a line with a `&` control operator is outside what the cwd resolver
//     attributes (#58 static boundary) and a trailing `&` is never `passReliable`.
// The `async: true` input and `bash.autoBackground` of omp 18.x no longer exist.
//
// Handler-level: the real index.ts handlers (tests/helpers/harness-handlers.mjs) and the real
// gates against temp repos — a source regex stays green under an `if (false)` mutant (#46).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadHarness, ctxFor } from './helpers/harness-handlers.mjs';
import { mkdtempReal } from './helpers/real-tmpdir.mjs';
import { readBackpressure } from '../gates/state-origin.mjs';

const { handlers } = await loadHarness();
const result = handlers.tool_result[0];

const TRACE = '{"v":1,"seq":4,"rootVpid":1073741824}';
const HANDOFF = { async: { state: 'running', jobId: 'sleep-1', type: 'bash' }, trace: TRACE, timeoutSeconds: 300 };
const backgroundJobs = (label) => ({
  wallTimeNoticeEmitted: false,
  backgroundJobs: [{ id: 'sleep-2', token: 1, pid: 3453777, label, observeOnly: true, streams: true }],
  timeoutSeconds: 300, wallTimeMs: 504.7, access: 'execute', trace: TRACE,
});

function repo(t) {
  const dir = mkdtempReal('async-bash-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // No inherited GIT_* (a hook or `git bisect run` exports GIT_DIR): the fixture must be its own repo.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const init = spawnSync('git', ['init', '-q'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  return dir;
}
const stateFile = (dir, name) => join(dir, '.omp', 'harness-state', name);
const read = (dir, name) => (existsSync(stateFile(dir, name)) ? readFileSync(stateFile(dir, name), 'utf8') : undefined);
const verdictState = (dir) => ['backpressure-status', 'backpressure-last-fail', 'test-history.json'].map((name) => read(dir, name));
const breadcrumbs = (dir) => (read(dir, 'session-log.jsonl') ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const bash = (dir, command, details) => result({ toolName: 'bash', input: { command }, isError: false, content: [], details }, ctxFor(dir));

test('60s handoff (details.async.state "running") is no verdict: a recorded FAIL and its last-fail survive, the breadcrumb is PENDING', async (t) => {
  const dir = repo(t);
  await bash(dir, 'node --test', { exitCode: 1 });
  assert.equal(readBackpressure(dir).status, 'FAIL');
  const before = verdictState(dir);
  await bash(dir, 'node --test', HANDOFF);
  assert.deepEqual(verdictState(dir), before, 'a run that is still going has neither passed nor failed');
  const { kind, result: outcome } = breadcrumbs(dir).at(-1);
  assert.deepEqual({ kind, outcome }, { kind: 'test', outcome: 'PENDING' });
});

test('60s handoff does not turn a recorded PASS into anything else either', async (t) => {
  const dir = repo(t);
  await bash(dir, 'node --test', {});
  assert.equal(readBackpressure(dir).status, 'PASS');
  const before = verdictState(dir);
  await bash(dir, 'node --test', HANDOFF);
  assert.deepEqual(verdictState(dir), before);
});

test('`cmd &` (details.backgroundJobs, no details.async): a line that backgrounds work records no verdict', async (t) => {
  const dir = repo(t);
  await bash(dir, 'node --test', { exitCode: 1 });
  const before = verdictState(dir);
  for (const command of ['node --test a.test.mjs &', 'npm test &', 'npm test > out.log 2>&1 &', '(npm test) &', 'nohup npm test &', './server & npm test']) {
    await bash(dir, command, backgroundJobs(command.split(' &')[0]));
    assert.deepEqual(verdictState(dir), before, `${command} returned while a job was still running: the FAIL stands`);
  }
  // The failure side too: the exit of `./server & npm test` is not recorded either.
  await bash(dir, './server & npm test', { ...backgroundJobs('./server'), exitCode: 1 });
  assert.deepEqual(verdictState(dir), before, 'a failing line that backgrounds work does not replace the recorded FAIL');
});
