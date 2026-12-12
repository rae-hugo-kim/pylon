// selective-commit-probe.test.mjs — selective-commit probe (#139) of gates/harness-version-check.mjs,
// and the settings read it shares with the reviewer-nesting probe (#159, recursion-depth-probe.test.mjs).
//
// On every call the gate asks `omp config list --json` in the session root — once per run, for all config
// probes — and, while `commit.enabled` reads `true`, emits HARNESS SELECTIVE COMMIT ON with the
// `.omp/config.yml` fix. Contract under test:
//   - `value: true` => the reminder, naming the file, the `commit:` key and `enabled: false` — on a session
//     start, a turn-start recheck and a manual run alike, and again on the next call (no notice marker:
//     the reminder stops the moment the file is fixed, like HARNESS STALE)
//   - `value: false` => silent
//   - an omp that does not list the key (omp < 18.20.1), an omp that fails, an omp missing from PATH, or
//     a hung omp => silent, exit 0, nothing on stderr
//   - an answer that does not carry a boolean `true` for the key (the plain, ANSI-wrapped `true` of a
//     FORCE_COLOR shell; a string "true"; an entry without `value`; garbage) => silent — the probe never
//     guesses
//   - the question is exactly `config list --json`, asked ONCE, IN the session root (native project
//     settings are `<cwd>/.omp/config.yml`, no ancestor walk), so the probe sees what the session sees
//   - runs before the source-repo skip: the source repo (no `source_remote`) and a consumer both get it
//
// Fixtures and the omp stub live in helpers/omp-settings-stub.mjs (POSIX-only; no case reads the host's omp).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { skipUnless } from './helpers/capabilities.mjs';
import { POSIX_ONLY, LIST_QUESTION, withRepo, runGate, ompStubEnv, calls, listJson, entry, listPrints, listAnswers } from './helpers/omp-settings-stub.mjs';

const NOTICE = 'HARNESS SELECTIVE COMMIT ON';
const KEY = 'commit.enabled';

test('commit.enabled true: the reminder names the fix and repeats on every call (session start, turn start, manual run)', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const env = listAnswers(fx, { [KEY]: true });
    const payloads = { 'session start': { has_ui: true }, 'turn-start recheck': { max_age_ms: 3_600_000 }, 'manual run': {} };
    for (const [name, payload] of Object.entries(payloads)) {
      const r = runGate(fx.repo, env, payload);
      assert.equal(r.status, 0, `${name}: exit must stay 0: ${r.stderr}`);
      assert.ok(r.stdout.startsWith(NOTICE), `${name}: stdout must lead with the reminder, got: ${r.stdout}`);
      assert.match(r.stdout, /set `enabled: false` under the top-level `commit:` key/, `${name}: the fix must name the key to set, not a block to append`);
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

// One settings read serves every config probe: the gate runs at each turn start, so a read per key would
// add an omp process per probe to every turn.
test('the settings are asked for exactly once per run — `config list --json`, in the session root', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const r = runGate(fx.repo, listAnswers(fx, { [KEY]: true, 'task.maxRecursionDepth': 1 }));
    assert.ok(r.stdout.startsWith(NOTICE));
    const lines = calls(fx);
    assert.deepEqual(lines.filter((line) => line.startsWith('config')), [LIST_QUESTION], `one settings read for both probes, calls were: ${lines.join(' | ')}`);
    assert.equal(lines[lines.indexOf(LIST_QUESTION) - 1], fx.repo, 'the question is asked with cwd = session root, where omp reads <cwd>/.omp/config.yml');
  });
});

test('commit.enabled false is silent', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const r = runGate(fx.repo, listAnswers(fx, { [KEY]: false }), { has_ui: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout + r.stderr, '', 'no reminder and nothing on stderr');
    assert.ok(calls(fx).includes(LIST_QUESTION), 'the question was still asked');
  });
});

test('an omp whose settings lack the key (omp < 18.20.1) is silent, exit 0', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const r = runGate(fx.repo, listAnswers(fx, { 'some.other.setting': true }), { has_ui: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout + r.stderr, '', 'no reminder');
    assert.ok(calls(fx).includes(LIST_QUESTION), 'the question was asked');
  });
});

test('an omp that fails the question (exit 1, text on stderr) is silent, exit 0', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const env = ompStubEnv(fx, 'case "$*" in config*) echo "Unknown command: $2" >&2; exit 1;; *) echo "omp/18.0.0";; esac');
    const r = runGate(fx.repo, env, { has_ui: true });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout + r.stderr, '', 'no reminder, and omp\'s stderr must not leak into the session-start note');
    assert.ok(calls(fx).includes(LIST_QUESTION), 'the question was asked and answered with exit 1');
  });
});

// Only an entry whose `value` is the boolean true reminds. omp colors its plain output under FORCE_COLOR
// (`\e[32mtrue\e[39m`, measured; NO_COLOR does not undo it), a string "true" is not a YAML boolean, and a
// false reminder would nag a checkout that is already configured — so every other shape stays silent.
test('only a JSON `value: true` reminds — plain, ANSI-wrapped, string, or malformed answers are silent', { skip: POSIX_ONLY }, () => {
  // Each entry is the stub's stdout for the question: a literal, or a printf FORMAT (real ESC bytes).
  const answers = {
    'plain true': { literal: 'true' },
    'ANSI-wrapped true (FORCE_COLOR)': { format: '\\033[32mtrue\\033[39m\\n' },
    'string "true"': { literal: listJson({ [KEY]: entry('true') }) },
    'value 1': { literal: listJson({ [KEY]: entry(1) }) },
    'entry without value (redacted shape)': { literal: listJson({ [KEY]: { redacted: true, type: 'boolean', description: '' } }) },
    'entry is not an object': { literal: listJson({ [KEY]: true }) },
    'a JSON array': { literal: listJson([{ key: KEY, value: true }]) },
    'JSON null': { literal: 'null' },
    'empty': { literal: '' },
    'truncated JSON': { literal: `{"${KEY}": {"value": tr` },
  };
  for (const [name, answer] of Object.entries(answers)) {
    withRepo({}, (fx) => {
      const env = answer.format
        ? ompStubEnv(fx, `case "$*" in "${LIST_QUESTION}") printf '${answer.format}';; *) echo "omp/19.5.1";; esac`)
        : listPrints(fx, answer.literal);
      const r = runGate(fx.repo, env);
      assert.equal(r.status, 0, `${name}: exit must stay 0`);
      assert.equal(r.stdout + r.stderr, '', `${name}: must stay silent`);
    });
  }
});

// The list names every setting (146 KB on omp 19.5.1). Node caps a child's stdout at 1 MB unless told
// otherwise, and an answer cut off there would silence every config probe at once.
test('a settings list larger than 1 MB is still read', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const list = join(fx.root, 'big-list.json');
    writeFileSync(list, listJson({ 'padding.setting': entry('x'.repeat(1_500_000)), [KEY]: entry(true) }));
    const r = runGate(fx.repo, ompStubEnv(fx, `case "$*" in "${LIST_QUESTION}") cat "${list}";; *) echo "omp/19.5.1";; esac`));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith(NOTICE), `a 1.5 MB answer must still be parsed, got: ${r.stdout.slice(0, 200)}`);
  });
});

// PATH holds ONLY a node symlink: `omp` is absent no matter where the host installed it (it may sit
// beside node or git), which is the CI case.
test('omp missing from PATH is silent, exit 0', { skip: POSIX_ONLY || skipUnless('symlink') }, () => {
  withRepo({}, (fx) => {
    const bin = join(fx.root, 'node-only-bin');
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, 'node'));
    const r = runGate(fx.repo, { PATH: bin }, { has_ui: true });
    assert.equal(r.status, 0, `exit must stay 0: ${r.stderr}`);
    assert.equal(r.stdout + r.stderr, '', 'no reminder and no error output');
  });
});

// The probe bounds the settings read with a hard kill: an omp that ignores SIGTERM must not hold the gate
// (and the session start behind it) until the process gives up on its own, 20s later here. The read is
// not retried for the second probe — a hung omp holds the gate for one timeout, not one per key.
test('a hung omp that ignores SIGTERM is cut off at the probe timeout, once — silent, exit 0', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    const r = runGate(fx.repo, ompStubEnv(fx, "trap '' TERM; exec sleep 20"), {}, 10_000);
    assert.equal(r.status, 0, `the gate must return on its own well inside 10s (signal: ${r.signal})`);
    assert.equal(r.stdout + r.stderr, '', 'no reminder and no error output');
    assert.deepEqual(calls(fx).filter((line) => line.startsWith('config')), [LIST_QUESTION], 'the hung read is not repeated');
  });
});

test('runs before the source-repo skip: the source repo and a consumer are both reminded', { skip: POSIX_ONLY }, () => {
  withRepo({}, (fx) => {
    assert.ok(runGate(fx.repo, listAnswers(fx, { [KEY]: true })).stdout.startsWith(NOTICE), 'source repo (no source_remote)');
  });
  withRepo({ consumer: true }, (fx) => {
    assert.ok(runGate(fx.repo, listAnswers(fx, { [KEY]: true })).stdout.startsWith(NOTICE), 'consumer repo (source_remote set)');
  });
});
