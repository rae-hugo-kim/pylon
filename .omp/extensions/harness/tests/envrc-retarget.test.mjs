// envrc-retarget.test.mjs — #173 (decision B): a session whose applicable `.envrc` assigns a
// git-retargeting variable is told so once, at its start.
//
// omp >= 19.3.0 runs a direnv preflight on every bash call and merges an approved `.envrc`
// into the command's environment; the call's `event.input` stays `{ command }`, so the commit
// tripwire and the cross-repo guard never see a `GIT_DIR` that arrives that way (#163 U4).
// The check is static: the nearest `.envrc` at or above the session directory (the file
// direnv's own lookup picks — measured with the embedded direnv 2.38.2), literal assignments
// only.
//
// Run: node --test .omp/extensions/harness/tests/envrc-retarget.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envrcRetargetWarning, retargetVars } from '../gates/envrc-retarget.mjs';
import { loadHarness } from './helpers/harness-handlers.mjs';

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'envrc-'));
  const run = async () => { try { return await fn(root); } finally { rmSync(root, { recursive: true, force: true }); } };
  return run();
}
function dir(root, ...parts) {
  const d = join(root, ...parts);
  mkdirSync(d, { recursive: true });
  return d;
}

// ---- the static reader ----------------------------------------------------------------

test('retargetVars: the five names, in every literal assignment spelling', () => {
  assert.deepEqual(retargetVars('export GIT_DIR=/e/.git\nexport GIT_WORK_TREE=/e\n'), ['GIT_DIR', 'GIT_WORK_TREE']);
  assert.deepEqual(retargetVars('GIT_INDEX_FILE=/tmp/idx\n'), ['GIT_INDEX_FILE']);
  assert.deepEqual(retargetVars('export A=1 GIT_COMMON_DIR=/e/.git\n'), ['GIT_COMMON_DIR']);
  assert.deepEqual(retargetVars('  declare -x CDPATH=/srv\n'), ['CDPATH']);
  assert.deepEqual(retargetVars('CDPATH+=:/srv\n'), ['CDPATH']);
  assert.deepEqual(retargetVars('use nix; export GIT_DIR=x\n'), ['GIT_DIR']);
  assert.deepEqual(retargetVars('export \\\n  GIT_DIR=/e/.git\n'), ['GIT_DIR'], 'a continued export');
  assert.deepEqual(retargetVars('export GIT_DIR=/e/.git\r\nexport CDPATH=/x\r\n'), ['GIT_DIR', 'CDPATH'], 'CRLF file');
  // Quoted and default-assignment spellings bash takes as well (review r1).
  assert.deepEqual(retargetVars('export "GIT_DIR=/e/.git"\n'), ['GIT_DIR']);
  assert.deepEqual(retargetVars("declare -x 'GIT_WORK_TREE=/e'\n"), ['GIT_WORK_TREE']);
  assert.deepEqual(retargetVars("export 'GIT_WORK_TREE'=/e\n"), ['GIT_WORK_TREE']);
  assert.deepEqual(retargetVars('export "GIT_DIR"=/e/.git\n'), ['GIT_DIR']);
  assert.deepEqual(retargetVars(': ${GIT_DIR:=/e/.git}\nexport GIT_DIR\n'), ['GIT_DIR']);
  assert.deepEqual(retargetVars(': "${CDPATH=/srv}"\n'), ['CDPATH']);
});

test('retargetVars: names are reported once, in a fixed order', () => {
  assert.deepEqual(retargetVars('export CDPATH=/a\nexport GIT_DIR=/b\nexport CDPATH=/c\n'), ['GIT_DIR', 'CDPATH']);
});

test('retargetVars: nothing for other variables, look-alikes, reads and comment lines', () => {
  assert.deepEqual(retargetVars('export PATH=$PWD/bin:$PATH\nexport GIT_AUTHOR_NAME=x\nexport GIT_SSH_COMMAND="ssh -i k"\n'), []);
  assert.deepEqual(retargetVars('export MY_GIT_DIR=/x\nexport XCDPATH=/x\nexport GIT_DIRS=/x\n'), []);
  assert.deepEqual(retargetVars('echo "$GIT_DIR"\n[ "$GIT_DIR" = x ] && true\nunset GIT_DIR\ngit --git-dir=/x status\n'), []);
  assert.deepEqual(retargetVars('echo "${GIT_DIR:-unset}" "${GIT_DIR:+set}" "${GIT_DIR+=alt}"\nexport GIT_DIR\nread -r GIT_DIR < f\n'), [], 'reads, an alternative value, a bare export and `read` are not literal assignments');
  assert.deepEqual(retargetVars('# export GIT_DIR=/e/.git\n   # GIT_WORK_TREE=/e\n'), []);
  assert.deepEqual(retargetVars(''), []);
});

// ---- which file applies, and what the warning says ----------------------------------------

test('AC1: an `.envrc` in the session directory that assigns GIT_DIR / GIT_WORK_TREE -> HARNESS WARNING naming the variables and the file', async () => {
  await withRoot((root) => {
    const s = dir(root, 'S');
    writeFileSync(join(s, '.envrc'), `export GIT_DIR=${root}/E/.git\nexport GIT_WORK_TREE=${root}/E\n`);
    const warning = envrcRetargetWarning(s);
    assert.match(warning, /^HARNESS WARNING: /);
    assert.ok(warning.includes(join(s, '.envrc')), warning);
    assert.match(warning, /GIT_DIR, GIT_WORK_TREE/);
    assert.doesNotMatch(warning, /GIT_INDEX_FILE|GIT_COMMON_DIR|CDPATH/, 'only the assigned names');
    assert.doesNotMatch(warning, /HARNESS BLOCK/);
  });
});

test('AC1: each of the five names is reported', async () => {
  await withRoot((root) => {
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'CDPATH']) {
      const s = dir(root, name);
      writeFileSync(join(s, '.envrc'), `export ${name}=/somewhere\n`);
      assert.ok(envrcRetargetWarning(s)?.includes(`assigns ${name}.`), name);
    }
  });
});

test('AC1: no `.envrc`, or one without such an assignment -> nothing', async () => {
  await withRoot((root) => {
    const bare = dir(root, 'bare');
    assert.equal(envrcRetargetWarning(bare), null);
    const plain = dir(root, 'plain');
    writeFileSync(join(plain, '.envrc'), 'export NODE_ENV=development\nPATH_add bin\n# export GIT_DIR=/x\n');
    assert.equal(envrcRetargetWarning(plain), null);
    const empty = dir(root, 'empty');
    writeFileSync(join(empty, '.envrc'), '');
    assert.equal(envrcRetargetWarning(empty), null);
  });
});

test('the applicable file is the NEAREST `.envrc` at or above the session directory (direnv\'s lookup)', async () => {
  await withRoot((root) => {
    const parent = dir(root, 'P');
    const child = dir(parent, 'sub', 'deep');
    writeFileSync(join(parent, '.envrc'), 'export GIT_DIR=/e/.git\n');
    // An ancestor's file applies to a session started below it …
    assert.ok(envrcRetargetWarning(child)?.includes(join(parent, '.envrc')));
    // … until a nearer one shadows it: direnv loads only that one.
    writeFileSync(join(parent, 'sub', '.envrc'), 'export NODE_ENV=test\n');
    assert.equal(envrcRetargetWarning(child), null);
    assert.ok(envrcRetargetWarning(parent)?.includes(join(parent, '.envrc')), 'the parent session itself is still warned');
  });
});

test('a directory named `.envrc` is not an environment file: the lookup continues upward', async () => {
  await withRoot((root) => {
    const parent = dir(root, 'P');
    const child = dir(parent, 'sub');
    writeFileSync(join(parent, '.envrc'), 'export CDPATH=/srv\n');
    mkdirSync(join(child, '.envrc'));
    assert.ok(envrcRetargetWarning(child)?.includes(join(parent, '.envrc')));
  });
});

// ---- wiring: once per session, to the person and to the agent ---------------------------

const HUMAN = (calls) => ({ hasUI: true, ui: { notify: (message, type) => calls.push({ message, type }) } });

test('AC1 wiring: session_start notifies the person, and the FIRST before_agent_start hands the agent the same warning — once', async () => {
  await withRoot(async (root) => {
    const { handlers } = await loadHarness();
    const s = dir(root, 'S');
    writeFileSync(join(s, '.envrc'), `export GIT_DIR=${root}/E/.git\nexport GIT_WORK_TREE=${root}/E\n`);
    const calls = [];
    const ctx = { cwd: s, ...HUMAN(calls) };
    await handlers.session_start[0]({}, ctx);
    const shown = calls.filter((c) => /^HARNESS WARNING: .*\.envrc/.test(c.message));
    assert.equal(shown.length, 1, JSON.stringify(calls));
    assert.equal(shown[0].type, 'warning');
    assert.match(shown[0].message, /GIT_DIR, GIT_WORK_TREE/);

    const first = await handlers.before_agent_start[0]({}, ctx);
    assert.equal(first?.message?.customType, 'harness-reminder');
    assert.equal(first.message.content, shown[0].message, 'the agent gets the text the person got');
    const second = await handlers.before_agent_start[0]({}, ctx);
    assert.equal(second, undefined, 'not repeated on later turns of the same session');

    // A new session start in the same binding (`/new`, resume) is a session start again.
    await handlers.session_start[0]({}, ctx);
    const again = await handlers.before_agent_start[0]({}, ctx);
    assert.match(again?.message?.content ?? '', /^HARNESS WARNING: .*\.envrc/);
  });
});

test('AC1 wiring: a headless session (no UI) still briefs the agent; without the assignment both handlers stay silent', async () => {
  await withRoot(async (root) => {
    const { handlers } = await loadHarness();
    const s = dir(root, 'S');
    writeFileSync(join(s, '.envrc'), 'export GIT_INDEX_FILE=/tmp/other-index\n');
    const headless = { cwd: s, hasUI: false };
    await handlers.session_start[0]({}, headless);
    assert.match((await handlers.before_agent_start[0]({}, headless))?.message?.content ?? '', /assigns GIT_INDEX_FILE\./);

    const quiet = dir(root, 'Q');
    writeFileSync(join(quiet, '.envrc'), 'export NODE_ENV=development\n');
    const calls = [];
    const fresh = (await loadHarness()).handlers;
    await fresh.session_start[0]({}, { cwd: quiet, ...HUMAN(calls) });
    assert.deepEqual(calls.filter((c) => /envrc/.test(c.message)), []);
    assert.equal(await fresh.before_agent_start[0]({}, { cwd: quiet, ...HUMAN(calls) }), undefined);
  });
});

test('wiring: each agent loop is briefed once — another loop on the same handlers (an advisor) neither spends nor repeats the main loop\'s warning', async () => {
  await withRoot(async (root) => {
    const { handlers } = await loadHarness();
    const s = dir(root, 'S');
    writeFileSync(join(s, '.envrc'), 'export GIT_DIR=/e/.git\n');
    const as = (id) => ({ cwd: s, hasUI: false, agent: { id } });
    await handlers.session_start[0]({}, as('Main'));
    const warned = async (id) => /assigns GIT_DIR\./.test((await handlers.before_agent_start[0]({}, as(id)))?.message?.content ?? '');
    assert.deepEqual([await warned('advisor'), await warned('Main'), await warned('Main'), await warned('advisor')], [true, true, false, false]);
  });
});

test('envrcRetargetWarning never throws: an unusable cwd is "nothing to report" (review r1) — an empty one is not the process\'s own directory (review r2)', async () => {
  for (const cwd of [undefined, null, 42, {}]) assert.equal(envrcRetargetWarning(cwd), null, String(cwd));
  await withRoot((root) => {
    writeFileSync(join(root, '.envrc'), 'export GIT_DIR=/e/.git\n');
    const saved = process.cwd();
    process.chdir(root);
    try {
      assert.match(envrcRetargetWarning('.') ?? '', /assigns GIT_DIR\./, 'fixture: the process directory itself would warn');
      assert.equal(envrcRetargetWarning(''), null);
    } finally { process.chdir(saved); }
  });
});
