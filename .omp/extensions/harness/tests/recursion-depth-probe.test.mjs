// recursion-depth-probe.test.mjs — reviewer-nesting probe (#159) of gates/harness-version-check.mjs.
//
// omp 19.4.0 lowered the `task.maxRecursionDepth` default to 1, which strips the `task` tool from every
// subagent: the reviewer (depth 1) can no longer nest-spawn Pass 2/3. On every call the gate reads the
// effective omp settings in the session root and, while `task.maxRecursionDepth` leaves a depth-1
// subagent without `task`, emits HARNESS REVIEWER NESTING OFF with the `.omp/config.yml` fix.
// Contract under test:
//   - `value` 1 (the default) or 0 => the reminder, reporting the value and naming the file, the `task:`
//     key and `maxRecursionDepth: 2` — on a session start, a turn-start recheck and a manual run alike,
//     and again on the next call (no notice marker: the reminder stops the moment the file is fixed)
//   - `value` above 1, or negative (no cap) => silent
//   - the boundary is omp's own (`executor.ts`: a child at depth d loses `task` when
//     `max >= 0 && d >= max`; the reviewer is d = 1), so a fraction follows the same compare
//   - a value that is not a number, or an omp that does not list the key => silent
//   - both config reminders can be due at once: one stdout line each, selective commit first
//   - runs before the source-repo skip: the source repo and a consumer both get it
//
// The settings read itself (one `omp config list --json` per run, in the session root; a failing, hung or
// missing omp; malformed answers) is pinned in selective-commit-probe.test.mjs — both probes share it.
// Fixtures and the omp stub live in helpers/omp-settings-stub.mjs (POSIX-only; no case reads the host's omp).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { POSIX_ONLY, LIST_QUESTION, withRepo, runGate, calls, listJson, entry, listPrints, listAnswers } from './helpers/omp-settings-stub.mjs';

const NOTICE = 'HARNESS REVIEWER NESTING OFF';
const COMMIT_NOTICE = 'HARNESS SELECTIVE COMMIT ON';
const KEY = 'task.maxRecursionDepth';

test('maxRecursionDepth 1 (the omp 19.4.0+ default): the reminder names the fix and repeats on every call', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    // commit.enabled false is what this repo ships: the selective-commit probe stays silent.
    const env = listAnswers(fx, { 'commit.enabled': false, [KEY]: 1 });
    const payloads = { 'session start': { has_ui: true }, 'turn-start recheck': { max_age_ms: 3_600_000 }, 'manual run': {} };
    for (const [name, payload] of Object.entries(payloads)) {
      const r = runGate(fx.repo, env, payload);
      assert.equal(r.status, 0, `${name}: exit must stay 0: ${r.stderr}`);
      assert.ok(r.stdout.startsWith(NOTICE), `${name}: stdout must lead with the reminder, got: ${r.stdout}`);
      assert.match(r.stdout, /reads `1`/, `${name}: the measured value is reported`);
      assert.match(r.stdout, /set `maxRecursionDepth: 2` under the top-level `task:` key/, `${name}: the fix must name the key to set, not a block to append`);
      assert.match(r.stdout, /\.omp\/config\.yml/, `${name}: the fix must name the file`);
      assert.match(r.stdout, /new session/, `${name}: the setting takes effect at the next session start`);
      assert.equal(r.stderr, '', `${name}: nothing on stderr`);
    }
    // No notice marker throttles it: the next call reminds again, and nothing of the probe's is left on disk.
    const again = runGate(fx.repo, env, { has_ui: true });
    assert.ok(again.stdout.startsWith(NOTICE), 'a second session start must remind again — the reminder is not a one-shot');
    const stateDir = join(fx.repo, '.omp', 'state');
    const files = existsSync(stateDir) ? readdirSync(stateDir) : [];
    assert.deepEqual(files.filter((f) => f !== 'omp-version.json'), [], 'the probe writes no marker of its own (omp-version.json is the #31 record)');
  });
});

// omp strips `task` from a child at depth d when `max >= 0 && d >= max` (executor.ts, v19.5.1); the
// reviewer is the depth-1 child, so it keeps `task` exactly when max is negative or above 1.
test('the warning boundary is omp\'s own: 0..1 leaves the reviewer without `task`, negative or above 1 does not', { skip: POSIX_ONLY }, () => {
  const expectations = [
    [0, true], [1, true], [0.5, true],
    [2, false], [3, false], [16, false], [-1, false], [-2, false], [1.5, false],
  ];
  for (const [value, warns] of expectations) {
    withRepo({}, (fx) => {
      const r = runGate(fx.repo, listAnswers(fx, { [KEY]: value }), { has_ui: true });
      assert.equal(r.status, 0, `value ${value}: exit must stay 0: ${r.stderr}`);
      if (warns) {
        assert.ok(r.stdout.startsWith(NOTICE), `value ${value}: must remind, got: ${r.stdout}`);
        assert.ok(r.stdout.includes(`reads \`${value}\``), `value ${value}: the measured value is reported`);
      } else {
        assert.equal(r.stdout + r.stderr, '', `value ${value}: must stay silent`);
      }
      assert.ok(calls(fx).includes(LIST_QUESTION), `value ${value}: the settings were read`);
    });
  }
});

// omp's getter hands out a number for this key whatever the file holds (a non-number reads as the
// default — measured on 19.5.1), so anything else is not an answer the probe knows how to judge, and a
// false reminder would nag a checkout that is already configured.
test('only a numeric `value` reminds — a string, a boolean, null, a missing value or a missing key is silent', { skip: POSIX_ONLY }, () => {
  const answers = {
    'string "1"': listJson({ [KEY]: entry('1') }),
    'boolean true': listJson({ [KEY]: entry(true) }),
    'null value': listJson({ [KEY]: entry(null) }),
    'entry without value': listJson({ [KEY]: { type: 'number', description: '' } }),
    'key not listed (an omp without the setting)': listJson({ 'commit.enabled': entry(false) }),
  };
  for (const [name, raw] of Object.entries(answers)) {
    withRepo({}, (fx) => {
      const r = runGate(fx.repo, listPrints(fx, raw));
      assert.equal(r.status, 0, `${name}: exit must stay 0`);
      assert.equal(r.stdout + r.stderr, '', `${name}: must stay silent`);
    });
  }
});

test('both config reminders can be due at once: one stdout line each, selective commit first', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const r = runGate(fx.repo, listAnswers(fx, { 'commit.enabled': true, [KEY]: 1 }));
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 2, `two reminders, one line each, got: ${r.stdout}`);
    assert.ok(lines[0].startsWith(COMMIT_NOTICE), 'the #139 reminder keeps the lead');
    assert.ok(lines[1].startsWith(NOTICE), 'the nesting reminder follows on its own line');
  });
});

test('runs before the source-repo skip: the source repo and a consumer are both reminded', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    assert.ok(runGate(fx.repo, listAnswers(fx, { [KEY]: 1 })).stdout.startsWith(NOTICE), 'source repo (no source_remote)');
  });
  withRepo({ consumer: true }, (fx) => {
    assert.ok(runGate(fx.repo, listAnswers(fx, { [KEY]: 1 })).stdout.startsWith(NOTICE), 'consumer repo (source_remote set)');
  });
});
