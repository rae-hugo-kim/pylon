// omp-settings-stub.mjs — fixtures shared by the config-probe tests of gates/harness-version-check.mjs
// (selective-commit-probe.test.mjs #139, recursion-depth-probe.test.mjs #159).
//
// The gate reads the effective omp settings once per run: `omp config list --json` in the session root.
// `omp` here is always a stub placed FIRST on PATH, so no case reads the host's real omp — CI has none.
// The stub is a #!/bin/sh script, which CreateProcess cannot run: the suites using it are POSIX-only.
// The fixture root is a PHYSICAL path (mkdtempReal): the stub records `$PWD`, which the shell resolves,
// and on macOS the raw tmpdir is a symlinked alias (/var -> /private/var).

import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempReal } from './real-tmpdir.mjs';

export const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'gates', 'harness-version-check.mjs');
export const POSIX_ONLY = process.platform === 'win32' ? 'the omp stub is a #!/bin/sh script (not runnable through CreateProcess)' : false;
// The one question the config probes ask (argv after `omp`).
export const LIST_QUESTION = 'config list --json';

// Hermetic env: strip ambient GIT_* so a hook-provided GIT_DIR/GIT_INDEX_FILE cannot redirect fixtures.
export function cleanEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return env;
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

// Fixture: a plain directory carrying a harness-meta.json — the source repo by default. `consumer`
// adds a `source_remote` pointing at an EMPTY bare repo: the drift probe finds no harness tag there
// and stays silent, so stdout is the config probes' alone.
function makeRepo({ consumer = false } = {}) {
  const root = mkdtempReal('ocp-');
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.omp', 'extensions', 'harness'), { recursive: true });
  const meta = { version: '2026.92' };
  if (consumer) {
    git(root, ['init', '-q', '--bare', join(root, 'source.git')]);
    meta.source_remote = `file://${join(root, 'source.git')}`;
  }
  writeFileSync(join(repo, '.omp', 'extensions', 'harness', 'harness-meta.json'), JSON.stringify(meta));
  return { root, repo };
}

export function withRepo(opts, fn) {
  const fx = makeRepo(opts);
  try { return fn(fx); } finally { rmSync(fx.root, { recursive: true, force: true }); }
}

export function runGate(cwd, env, payload = {}, timeout) {
  return spawnSync('node', [GATE], {
    input: JSON.stringify({ session_state: { cwd }, ...payload }),
    cwd,
    encoding: 'utf-8',
    env: { ...cleanEnv(), ...env },
    timeout,
  });
}

// The stub records how it was asked (cwd, then argv) so a case can pin the question, not just the answer.
export function ompStubEnv(fx, body) {
  const bin = join(fx.root, 'stub-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'omp'), `#!/bin/sh\nprintf '%s\\n' "$PWD" "$*" >> "${join(fx.root, 'omp-calls.log')}"\n${body}\n`, { mode: 0o755 });
  return { PATH: `${bin}${delimiter}${process.env.PATH}` };
}
// Lines of the stub's call log: each call is its cwd, then its argv.
export const calls = (fx) => (existsSync(join(fx.root, 'omp-calls.log')) ? readFileSync(join(fx.root, 'omp-calls.log'), 'utf-8').trim().split('\n') : []);

// `omp config list --json` prints `{ "<key>": { "value", "type", "description" }, … }` on stdout and
// exits 0 (measured on 19.5.1, 2026-12-12; same shape in the v18.20.1 source). `entries` maps a key to
// its entry object, so a case can also hand over an entry without `value`.
export const listJson = (entries) => JSON.stringify(entries, null, 2);
export const entry = (value) => ({ value, type: typeof value, description: '' });
// `raw` is printed verbatim as omp's stdout for the question (no single quotes in it: it sits inside
// a single-quoted sh word); any other call answers like `omp --version`.
export const listPrints = (fx, raw) => ompStubEnv(fx, `case "$*" in "${LIST_QUESTION}") printf '%s\\n' '${raw}';; *) echo "omp/19.5.1";; esac`);
// `settings` maps keys to VALUES — the common case.
export const listAnswers = (fx, settings) => listPrints(fx, listJson(Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, entry(value)]))));
