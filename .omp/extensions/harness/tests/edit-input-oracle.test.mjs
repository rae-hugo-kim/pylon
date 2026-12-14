// edit-input-oracle.test.mjs — #158: editInputPaths against omp's own edit inspector.
//
// read-path.mjs claims its payload readers (`@@:open` sections, `*** Update File:` patches,
// hashline headers) name every file the `edit` tool would open. This test holds that claim to the
// shipped reference: the native addon omp runs (`~/.omp/natives/<version>/…/pi_natives.*.node`)
// exports `editInspect(mode, argsJson)` — what omp itself calls on every edit input to list its
// `paths`, the staged `entries` and the `fileOps` (MV / REM) — and every corpus input is run
// through it in BOTH modes. Where the inspector stages the input in a mode (`entries` or
// `fileOps` non-empty: that mode's tool would act on it), every path it lists must be among the
// gate's — fewer is a gate bypass, in that mode. The gate may read more: the hashline tool takes
// its headers behind leading text, so `[path#TAG]` rows are read whatever the form, and a row the
// sloppy tool treats as body text can only gate a file the call does not change (fail-closed;
// read-path.test.mjs pins those over-readings by name). The inspector throwing on any input is a
// failure, not a pass, and the corpus must stage a floor of rows — an addon whose API changed
// shape cannot make this test vacuously green.
//
// Skipped only when the addon of the installed omp is not on this host at all (no omp, no
// natives directory for its version, or a platform whose addon node cannot load): the shapes are
// then only pinned by read-path.test.mjs. An addon that loads but has no `editInspect`, or one
// whose results have another shape, FAILS: that is the API drift this test exists to catch.
// On an omp upgrade: run this first; a red row is a grammar change to mirror in read-path.mjs.
//
// Run: node --test .omp/extensions/harness/tests/edit-input-oracle.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { editInputPaths } from '../gates/read-path.mjs';

function nativeInspector() {
  let version;
  try { version = execFileSync('omp', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim(); }
  catch { return null; }
  const m = /(\d+\.\d+\.\d+)/.exec(version);
  if (!m) return null;
  const root = join(homedir(), '.omp', 'natives', m[1]);
  if (!existsSync(root)) return null;
  const require = createRequire(import.meta.url);
  const candidates = [root, ...readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(root, d.name))];
  let loaded = 0;
  for (const dir of candidates) {
    for (const name of readdirSync(dir)) {
      if (!/^pi_natives\..*\.node$/.test(name)) continue;
      let addon;
      try { addon = require(join(dir, name)); } catch { continue; /* wrong platform or ABI: try the next */ }
      loaded++;
      if (typeof addon.editInspect === 'function') return { version: m[1], editInspect: addon.editInspect };
    }
  }
  return loaded ? { version: m[1], editInspect: null } : null;
}

const native = nativeInspector();
const hunk = '@@\n-foo\n+bar\n';
const open = (p) => `@@:open ${p}\n@@:find\nfoo\n@@:rep\nbar\n`;
const upd = (p) => `*** Update File: ${p}\n${hunk}`;

// [mode, input] — every shape read-path.test.mjs pins for the sloppy tool, in its own mode.
const CORPUS = [
  ['sloppy', open('src/a.ts')],
  ['sloppy', open('src/a.ts') + open('src/b.ts')],
  ['sloppy', open('src/a.ts') + open('src/a.ts')],
  ['sloppy', '\n \n' + open('src/a.ts')],
  ['sloppy', '@@:begin\n' + open('src/a.ts')],
  ['sloppy', '@@:open src/a.ts\n@@:find\nfoo\n@@:after\nnew\n@@:find\nx\n@@:repn\ny\n'],
  ['sloppy', open('src/a.ts   ')],
  ['sloppy', open('  src/a.ts')],
  ['sloppy', open('\u0085src/a.ts')],
  ['sloppy', open('src/a.ts\u0085')],
  ['sloppy', open('\u0085"src/a.ts"')],
  ['sloppy', open('\uFEFFsrc/a.ts')],
  ['sloppy', '@@:open\tsrc/a.ts\n@@:find\nfoo\n@@:rep\nbar\n'],
  ['sloppy', '  @@:open src/a.ts\n@@:find\nfoo\n@@:rep\nbar\n'],
  ['sloppy', '@@:OPEN src/a.ts\n@@:find\nfoo\n@@:rep\nbar\n'],
  ['sloppy', '@@:open src/a.ts\r\n@@:find\r\nfoo\r\n@@:rep\r\nbar\r\n'],
  ['sloppy', open('/abs/file.md')],
  ['sloppy', open('local://plan.md')],
  ['sloppy', open('file:///abs/a%20b.md')],
  ['sloppy', open('[src/a.ts#1A2B]')],
  ['sloppy', open('~/y.md')],
  ['sloppy', open('"src/a.ts"')],
  ['sloppy', open('"src/a.ts')],
  ['sloppy', open('"src/x all"')],
  ['sloppy', open('src/x all')],
  ['sloppy', open('src/x ALL')],
  ['sloppy', open('src/x\tall')],
  ['sloppy', open('src/x\u00A0all')],
  ['sloppy', open('src/x\uFEFFall')],
  ['sloppy', open('src/ALL')],
  ['sloppy', open('src/a.ts') + '@@:end\n' + open('src/b.ts')],
  ['sloppy', open('src/a.ts') + '@@:end \n' + open('src/b.ts')],
  ['sloppy', '@@:open src/a.ts\n@@:find\nfoo\n@@:rep\n\\@@:open src/b.ts\nbar\n'],
  ['sloppy', '@@:open src/a.ts\n@@:find\nfoo\u2028@@:open src/b.ts\n@@:rep\nbar\n'],
  ['sloppy', open('src/a.ts') + '*** Update File: src/b.ts\n' + hunk],
  ['sloppy', open('src/a.ts') + '*** End Patch\n' + open('src/b.ts')],
  ['sloppy', open('src/a.ts') + '[src/b.ts#1A2B]\n+x\n'],
  ['sloppy', 'note\n' + open('src/a.ts')],
  ['sloppy', '@@:find\nfoo\n@@:rep\nbar\n'],
  ['sloppy', ''],
  ['sloppy', `*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('src/a.ts')}${upd('src/b.ts')}*** End Patch\n`],
  ['sloppy', `${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', `${upd('src/a.ts')}`],
  ['sloppy', `\n\n*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', '*** Begin Patch\r\n*** Update File: src/a.ts\r\n@@\r\n-foo\r\n+bar\r\n*** End Patch\r\n'],
  ['sloppy', `*** Begin Patch\n${upd('/abs/file.md')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('local://plan.md')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('"src/x all"')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('src/x all')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('  src/a.ts  ')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('src/a.ts\u0085')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('\uFEFFsrc/a.ts')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n*** Update File:src/a.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n*** Update File:\tsrc/a.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n***  Update File: src/a.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n*** update file: src/a.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n  *** Update File: src/a.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `  *** Begin Patch\n${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', `*** begin patch\n${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n\n${upd('src/a.ts')}*** End Patch\n`],
  ['sloppy', '*** Begin Patch\n*** Edit File: src/a.ts\n*** Find\nfoo\n*** Replace\nbar\n*** End Patch\n'],
  ['sloppy', '*** Begin Patch\n*** Add File: src/a.ts\n+x\n*** End Patch\n'],
  ['sloppy', '*** Begin Patch\n*** Delete File: src/a.ts\n*** End Patch\n'],
  ['sloppy', `*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n${hunk}*** End Patch\n`],
  ['sloppy', `*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n${upd('src/b.ts')}`],
  ['sloppy', '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-foo\n+[src/b.ts#1A2B]\n*** End Patch\n'],
  ['sloppy', `*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n` + open('src/b.ts')],
  ['sloppy', '[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  // r2: a blank line is a line of Rust whitespace — the tool skips each before the form marker
  ...['\u00A0', '\u0085', '\u3000', '\x0B', '\x0C', '\u2028', '\r\r', ' \u00A0\t', '\uFEFF'].flatMap((blank) => [
    ['sloppy', `${blank}\n` + open('src/a.ts')],
    ['sloppy', `${blank}\n*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n`],
  ]),
  ['sloppy', '\u00A0' + open('src/a.ts')],
  ['sloppy', '\n \u00A0\t\n\n' + open('src/a.ts')],
  // hashline-mode rows: the hashline tool takes its headers behind leading text (r2)
  ['hashline', '[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', '[src/a.ts#1A2B]\nPUT >5:\n+@@:open src/b.ts\n'],
  ['hashline', '[src/a.ts#1A2B]\nPUT >5:\n+*** Update File: src/b.ts\n'],
  ['hashline', '[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n[src/b.ts#3C4D]\nPUT 1.=1:\n+y\n'],
  ['hashline', '[src/a.ts#1A2B]\nMV src/b.ts\n'],
  ['hashline', '[src/a.ts#1A2B]\nREM\n'],
  ['hashline', '*** Begin Patch\n[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', 'note\n[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', '\u00A0\n[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', open('src/b.ts') + '[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', '@@:open src/b.ts\n@@:find\nfoo\n@@:rep\n[src/a.ts#1A2B]\nPUT 1.=1:\n+x\n'],
  ['hashline', open('src/a.ts')],
  ['hashline', `*** Begin Patch\n${upd('src/a.ts')}*** End Patch\n`],
];

// Every corpus input, in both modes: the gate does not know the session's mode.
const RUNS = CORPUS.flatMap(([, input]) => [['sloppy', input], ['hashline', input]]);

test('#158: editInputPaths names every file omp\'s native edit inspector stages, in either mode', { skip: native ? false : 'omp native addon not found for the installed omp' }, () => {
  assert.equal(typeof native.editInspect, 'function', `omp ${native.version}: the native addon loads but exports no editInspect — the inspector API moved; re-mirror read-path.mjs against the new one`);
  const sorted = (xs) => [...new Set(xs)].sort();
  const disagreements = [];
  const stagedRuns = { sloppy: 0, hashline: 0 };
  for (const [mode, input] of RUNS) {
    let inspected;
    try { inspected = native.editInspect(mode, JSON.stringify({ input })); }
    catch (e) { disagreements.push({ mode, input, why: `editInspect threw: ${String(e?.message ?? e)}` }); continue; }
    if (!inspected || !Array.isArray(inspected.paths) || !Array.isArray(inspected.entries) || !Array.isArray(inspected.fileOps)) {
      disagreements.push({ mode, input, why: 'editInspect returned an unexpected shape', inspected });
      continue;
    }
    const staged = inspected.entries.length > 0 || inspected.fileOps.length > 0;
    if (!staged) continue;
    stagedRuns[mode]++;
    const ref = sorted(inspected.paths);
    const got = sorted(editInputPaths(input));
    if (ref.length === 0) { disagreements.push({ mode, input, why: 'staged without any path listed — the inspector no longer names the files it stages', inspected }); continue; }
    const missed = ref.filter((p) => !got.includes(p));
    if (missed.length) disagreements.push({ mode, input, why: 'staged: the gate misses a path the tool would open', missed, ref, got });
  }
  assert.deepEqual(disagreements, [], `omp ${native?.version}: ${JSON.stringify(disagreements, null, 1)}`);
  // per-mode floors (measured on 19.5.1: sloppy 60, hashline 13 of 102 inputs): a drift in one
  // mode's inspector cannot hide behind the other's rows
  assert.ok(stagedRuns.sloppy >= 40 && stagedRuns.hashline >= 8, `the inspector staged only ${JSON.stringify(stagedRuns)} of ${RUNS.length / 2} inputs per mode — the corpus or the addon API changed shape`);
});
