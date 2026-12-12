#!/usr/bin/env node
// harness-version-check.mjs - drift probe (SessionStart + turn-start reminder + post-commit recheck)
// Purpose: Notify when local harness is behind the source remote, and TELL the
// agent to resolve it via /skill:harness-check (resolution beats reporting).
//
// Skip logic: if harness-meta.json has no `source_remote`, this IS the source
// repo. Consumer projects get `source_remote` + `commit_sha` written by the
// bootstrap skill.
//
// Version compare: primary = tag name (harness/YYYY.N), fallback = commit SHA.
// Cache: .omp/state/harness-version-check.json — 24h default window; callers may
// pass a smaller `max_age_ms` in the stdin payload (turn-start/commit rechecks use
// 1h). Failed probes write a short-lived marker (FAILURE_TTL_MS) so per-turn
// callers never re-stall on a dead network every invocation.
//
// Linked worktree (#68): when `git rev-parse --git-dir` != `--git-common-dir` the session runs in a
// `git worktree add` checkout (Orca cards included). The harness files are per-worktree copies, so the
// directive never says harness-check there: it reports BEHIND MAIN (main's committed meta is current →
// merge main's branch here) or STALE (linked worktree) (main is behind too → sync in the main checkout,
// commit, then merge). Cache file: harness-version-check.linked.json (main/single checkouts keep
// harness-version-check.json).
//
// omp update probe (#31): at a session start that has a UI context (payload `has_ui: true`),
// `omp --version` is compared with the version recorded in .omp/state/omp-version.json; a change
// emits one HARNESS NOTE (emitIfOmpChanged).
//
// Config probes: on every call the effective omp settings are read once in the session root
// (`omp config list --json`, ompSetting) and two keys are judged.
//   - Selective commit (#139): `commit.enabled` `true` emits HARNESS SELECTIVE COMMIT ON with the
//     `.omp/config.yml` fix (emitIfSelectiveCommitEnabled).
//   - Reviewer nesting (#159): `task.maxRecursionDepth` from 0 to 1 (omp 19.4.0+ defaults to 1) emits
//     HARNESS REVIEWER NESTING OFF with the `.omp/config.yml` fix (emitIfReviewerNestingBlocked).

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, renameSync, realpathSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;
const NOTICE_TTL_MS = 24 * 60 * 60 * 1000;   // shared by the hooks-inactive and policy-shadow probes
const SHORT_LIVED = 'Ignore this if the worktree is short-lived and will be deleted.';
// A branch name is interpolated into the agent-directed `git merge` line only when it matches this.
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/;
// Ambient repo-location variables (a hook or wrapper may export them) would redirect the linked-worktree
// git calls away from the session cwd and silently reinstate the pre-#68 directive.
const REPO_ENV_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'];
// A line of `omp --version` output that carries the version (`omp/18.18.6` today): an optional
// `omp/` or `omp ` prefix, an optional `v`, a dotted numeric version with an optional
// prerelease/build suffix, then whitespace or end of line. Group 1 is set for the `omp/` prefix —
// such a line is authoritative; the looser shapes are used only when no line has it, so a banner that
// names another version ("omp 18.20.0 is available") is not taken for the installed one. Text after
// the version (`omp/18.19.0 (canary)`) and unrelated lines are ignored: the common cosmetic changes do
// not silently switch the probe off (other shapes still read as "no version"). The same pattern vets
// the RECORDED value before a notice echoes it.
const OMP_VERSION_LINE_RE = /^(?:(omp\/)|omp )?v?(\d+(?:\.\d+){2,}(?:[-+][0-9A-Za-z.+-]*[0-9A-Za-z])?)(?:\s|$)/;
const OMP_VERSION_MAX_LENGTH = 64;   // longer than any real version; bounds what a notice can echo
// `omp --version` answers in ~15 ms. The bound (enforced with SIGKILL — a process that ignores
// SIGTERM would otherwise hold the gate) keeps a hung omp from eating the caller's 15s gate budget,
// which the ls-remote probe (10s) further down also draws on.
const OMP_VERSION_TIMEOUT_MS = 2000;
// `omp config list --json` loads the settings layers before answering (0.12 s measured on 19.5.1,
// 2026-12-12); the bound is a hard kill for the same reason as above. It is read at most once per gate
// run (ompSetting), so the worst case at a UI session start stays 2 + 2 + 10 s, inside the caller's
// 15 s gate budget (#139 review r1).
const OMP_CONFIG_TIMEOUT_MS = 2000;
// The answer lists every setting (146 KB on 19.5.1); Node's default 1 MB cap would turn a larger list
// into a silent probe.
const OMP_CONFIG_MAX_BUFFER = 16 * 1024 * 1024;
let ompSettingsMemo;   // { root, settings }: the last `omp config list --json` read; settings null when unreadable
let linkedMemo;   // detectLinkedWorktree(cwd) result, computed at most once and only when something needs it
function getLinked() {
  if (linkedMemo === undefined) linkedMemo = detectLinkedWorktree(cwd);
  return linkedMemo;
}

let stdin = '';
try { stdin = readFileSync(0, 'utf-8'); } catch { /* no stdin is fine */ }
let data = {};
try { data = JSON.parse(stdin); } catch { /* ignore */ }

const force = process.argv.includes('--force');
const cwd = data?.session_state?.cwd || process.cwd();

// Freshness window: stdin payload `max_age_ms` overrides the 24h default (0 = always refetch).
const rawMaxAge = data?.max_age_ms;
const maxAgeMs = typeof rawMaxAge === 'number' && Number.isFinite(rawMaxAge) && rawMaxAge >= 0 ? rawMaxAge : CACHE_TTL_MS;

// Log rotation: rotate hook-debug.log if it exceeds 1MB
const debugLogPath = join(cwd, '.omp', 'harness-state', 'hook-debug.log');
try {
  if (existsSync(debugLogPath) && statSync(debugLogPath).size > 1048576) {
    renameSync(debugLogPath, debugLogPath + '.old');
  }
} catch { /* ignore rotation errors */ }

const metaPath = join(cwd, '.omp/extensions/harness/harness-meta.json');
if (!existsSync(metaPath)) process.exit(0);

let meta;
try { meta = JSON.parse(readFileSync(metaPath, 'utf-8')); } catch { process.exit(0); }
// Hook activation probe (#26): `core.hooksPath` is LOCAL git config, so no file sync
// (init template copy, harness-sync) can ever propagate it. A repo that ships
// `.githooks/` but never pointed git at it has the whole commit/push gate layer
// declared in AGENTS.md silently dead. Runs before the source-repo skip on purpose:
// the probe is one `git config` read and applies to every repo carrying hooks.
emitIfHooksInactive(cwd);
// Policy shadow probe (#35): OMP's native provider (priority 100) REPLACES a root
// AGENTS.md at the same depth when a non-empty `.omp/AGENTS.md` exists, so the harness
// policy is silently absent from the session. Runs before the source-repo skip.
emitIfPolicyShadowed(cwd);
// Selective-commit probe (#139): while omp's `/commit` / eval `commit` path is on in this checkout, the
// system prompt routes commits around the harness command layer. Runs before the source-repo skip and
// on every call (same channel and cadence as HARNESS STALE).
emitIfSelectiveCommitEnabled(cwd);
// Reviewer-nesting probe (#159): while `task.maxRecursionDepth` leaves a depth-1 subagent without the
// `task` tool, the reviewer cannot spawn Pass 2/3 and no review sidecar can be produced. Same placement
// and cadence as the selective-commit probe, and the same settings read.
emitIfReviewerNestingBlocked(cwd);
// omp update probe (#31): only for a session start that has a UI context. index.ts passes
// `has_ui: true` from session_start when the session has one (pinned by
// tests/drift-recheck-wiring.test.mjs). Every other call leaves the one-shot note alone: the
// turn-start and post-commit rechecks hand gate stdout to the AGENT, a headless `omp -p` or subagent
// session start would only log it (measured 2026-11-13: ctx.hasUI is false there), and a manual run
// carries no flag. Known limit: `has_ui` is omp's ctx.hasUI, not proof that a person sees the note —
// an ACP session reports a UI whose `notify` only logs (omp extensions doc, "ACP mode") and shares
// ctx.mode "rpc" with RPC clients, so it cannot be told apart here and can still spend the note
// unseen. Runs before the source-repo skip: both repo kinds get it.
if (data?.has_ui === true) emitIfOmpChanged(cwd, Boolean(meta?.source_remote));

const sourceRemote = meta.source_remote;
if (!sourceRemote) process.exit(0);

// Linked worktrees (#68) get their own cache file so a state dir shared with (or copied from) a main
// checkout never serves one mode's cached probe to the other.
const cachePath = join(cwd, '.omp/state', getLinked() ? 'harness-version-check.linked.json' : 'harness-version-check.json');
const now = Date.now();

if (!force && existsSync(cachePath)) {
  try {
    const cached = JSON.parse(readFileSync(cachePath, 'utf-8'));
    const window = cached.failed ? FAILURE_TTL_MS : maxAgeMs;
    // A checkedAt in the FUTURE means the wall clock stepped backwards since the cache was written
    // (WSL2 measured: -1.8s steps). `now - checkedAt` is then negative and satisfies ANY window,
    // including max_age_ms 0 — the caller asked for a refetch and got a stale hit. Treat it as stale.
    const age = now - cached.checkedAt;
    if (cached.checkedAt && age >= 0 && age < window) {
      // A failure marker preserves the last-known remote info (below) — a KNOWN drift
      // keeps being reported through failure windows instead of going silent for
      // FAILURE_TTL_MS; only the re-probe is backed off.
      if (cached.remoteLatestVersion) emitIfDrift(meta, cached);
      process.exit(0);
    }
  } catch { /* stale/corrupt cache — refetch */ }
}

let remote;
try {
  const output = execFileSync(
    'git',
    ['ls-remote', '--tags', sourceRemote, 'refs/tags/harness/*'],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 },
  );
  remote = parseRemoteTags(output);
} catch {
  // Network/auth failure: record a short-lived failure marker so frequent callers
  // (turn-start recheck) back off instead of stalling on ls-remote every time.
  // Carry over the previous cache's remote fields — never clobber last-known-good
  // drift data with a bare marker — and still EMIT a known drift on this very call:
  // a failed probe must never silence a directive we already know applies.
  let keep = {};
  try {
    const prev = JSON.parse(readFileSync(cachePath, 'utf-8'));
    if (prev && typeof prev === 'object') keep = prev;
  } catch { /* no prior cache */ }
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ ...keep, checkedAt: now, failed: true, source: sourceRemote }, null, 2));
  } catch { /* ignore cache write failure */ }
  if (keep.remoteLatestVersion) emitIfDrift(meta, keep);
  process.exit(0);
}

if (!remote?.remoteLatestVersion) process.exit(0);

try {
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify({
    checkedAt: now,
    remoteLatestVersion: remote.remoteLatestVersion,
    remoteLatestSha: remote.remoteLatestSha,
    source: sourceRemote,
  }, null, 2));
} catch { /* ignore cache write failure */ }

emitIfDrift(meta, remote);
process.exit(0);

function parseRemoteTags(output) {
  const re = /^([0-9a-f]{40})\s+refs\/tags\/harness\/(\d{4})\.(\d+)(\^\{\})?$/gm;
  let best = null;
  let m;
  while ((m = re.exec(output)) !== null) {
    const [, sha, yr, seq, caret] = m;
    const version = `${yr}.${seq}`;
    const peeled = Boolean(caret);
    // Annotated tags list the tag-object line before the peeled `^{}` line; prefer the
    // peeled COMMIT sha on equal rank — harness-sync stores `rev-parse HEAD` (a commit
    // sha) in meta, so comparing against the tag-object sha would report drift forever.
    if (!best || versionGreater(version, best.version) || (version === best.version && peeled && !best.peeled)) {
      best = { version, sha, peeled };
    }
  }
  return best ? { remoteLatestVersion: best.version, remoteLatestSha: best.sha } : null;
}

// (year, seq) tuple compare — no arithmetic packing, so seq never overflows the year.
function versionParts(v) {
  const m = /^(\d{4})\.(\d+)$/.exec(v || '');
  return m ? [+m[1], +m[2]] : null;
}
function versionGreater(a, b) {
  const x = versionParts(a), y = versionParts(b);
  if (!x || !y) return false;
  return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1];
}

// Drift classification of the local meta (main/single checkouts): 'stale' = a newer remote tag exists,
// 'drift' = a commit SHA that differs from the remote's, null = current. The linked-worktree path
// classifies on its own (version-aware, see emitLinkedDrift).
function driftKind(m, remoteInfo) {
  const rv = remoteInfo.remoteLatestVersion;
  const rsha = remoteInfo.remoteLatestSha;
  if (versionGreater(rv, m.version)) return 'stale';
  if (m.commit_sha && rsha && m.commit_sha !== rsha) return 'drift';
  return null;
}

function emitIfDrift(localMeta, remoteInfo) {
  if (getLinked()) { emitLinkedDrift(localMeta, remoteInfo); return; }

  const kind = driftKind(localMeta, remoteInfo);
  if (!kind) return;

  const lv = localMeta.version;
  const rv = remoteInfo.remoteLatestVersion;
  if (kind === 'stale') {
    console.log(`HARNESS STALE: local harness ${lv} → remote ${rv}. Before starting the next task, run /skill:harness-check to sync (working tree dirty? ask the user first). Do not silently ignore this.`);
  } else {
    console.log(`HARNESS DRIFT: version matches (${lv}) but commit SHA differs from source. Before starting the next task, run /skill:harness-check (working tree dirty? ask the user first).`);
  }
}

// Linked worktree (#68): the harness files are per-worktree copies, so syncing here forks them from
// main and the next merge conflicts on every harness file (measured on chats/bonefish: 14 conflicts).
// The right path is "sync once in the main checkout and commit, then merge into the worktree" — so this
// never points at harness-check. Compares against the harness-meta.json COMMITTED on the main
// checkout's branch (what a merge would bring), not its working copy. Two labels only: BEHIND MAIN
// (merging main would cure the drift) and STALE (linked worktree) (it would not, or main is unknown).
// (Module constants live at the top: this module runs top-level code before reaching these function
// declarations, and a const is not hoisted.)
function emitLinkedDrift(localMeta, remoteInfo) {
  const linked = getLinked();
  const lv = localMeta.version;
  const rv = remoteInfo.remoteLatestVersion;
  const rsha = remoteInfo.remoteLatestSha;
  // Version-aware: a worktree AHEAD of the (possibly cached) remote probe — e.g. right after merging a
  // main that synced past the last cached tag — is current; comparing its SHA to the older tag's would
  // send the user back to main for a no-op sync.
  let kind = null;
  if (versionGreater(rv, lv)) kind = 'stale';
  else if (!versionGreater(lv, rv) && localMeta.commit_sha && rsha && localMeta.commit_sha !== rsha) kind = 'drift';
  if (!kind) return;

  const mainMeta = readMainMeta(linked);
  const how = mergePhrase(linked);
  if (mainCures(mainMeta, localMeta, remoteInfo, kind)) {
    const mainAt = mainMeta.version === lv && mainMeta.commit_sha ? `${mainMeta.version} (${String(mainMeta.commit_sha).slice(0, 7)})` : mainMeta.version;
    console.log(`HARNESS BEHIND MAIN: this linked worktree has harness ${lv}, main already at ${mainAt}. Run ${how} here; do not run harness-check in a linked worktree (each worktree would sync its own copy and diverge from main). ${SHORT_LIVED}`);
    return;
  }
  const where = linked.bare ? 'the worktree you treat as main (this repo\'s main worktree is bare, so there is no main checkout)'
    : linked.path ? `the main checkout ${JSON.stringify(linked.path)}` : 'the main checkout';
  const what = kind === 'stale' ? `local harness ${lv} → remote ${rv}` : `version matches (${lv}) but commit SHA differs from source`;
  console.log(`HARNESS STALE (linked worktree): ${what}. Sync in ${where} and commit there, then bring it here with ${how}; do not run harness-check in a linked worktree. ${SHORT_LIVED}`);
}

// Would merging main's committed meta cure this worktree's drift?
//  - main behind the worktree: no (nothing to merge, and the worktree must not be told to downgrade).
//  - main ahead: yes when main itself is not behind the latest remote tag. SHA is compared only at EQUAL
//    versions (metaCurrent) — main synced past a cached/outdated probe is current.
//  - equal versions: only a SHA drift can be cured, and only by main carrying the remote's SHA itself —
//    a main meta WITHOUT commit_sha would just delete the sha and silence the drift.
function mainCures(main, local, remoteInfo, kind) {
  if (!main) return false;
  if (versionGreater(local.version, main.version)) return false;
  if (versionGreater(main.version, local.version)) return metaCurrent(main, remoteInfo);
  const rsha = remoteInfo.remoteLatestSha;
  return kind === 'drift' && Boolean(rsha) && main.commit_sha === rsha;
}

function metaCurrent(m, remoteInfo) {
  const rv = remoteInfo.remoteLatestVersion;
  const rsha = remoteInfo.remoteLatestSha;
  if (versionGreater(rv, m.version)) return false;
  if (versionGreater(m.version, rv)) return true;
  return !(m.commit_sha && rsha && m.commit_sha !== rsha);
}

// The branch name reaches an agent-directed command line, and git allows `;`, `$()`, backticks in refs:
// only a conservative charset is interpolated (as the unambiguous `refs/heads/<branch>` — a same-named
// tag would win the short form); anything else, a detached main (its SHA is stale once main syncs) or a
// bare main falls back to prose.
function mergePhrase(l) {
  if (l.branch && SAFE_REF.test(l.branch)) return `\`git merge refs/heads/${l.branch}\` (or rebase)`;
  if (l.bare || !l.path) return 'a merge or rebase of the branch you treat as main';
  if (!l.branch) return 'a merge or rebase of the main checkout\'s HEAD commit (it is detached)';
  return 'a merge or rebase of the main checkout\'s current branch';
}

// Linked-worktree probe via git itself (not repo-root.mjs): `--git-dir` != `--git-common-dir` is the
// definition of a linked worktree, and the main checkout's path + branch need `git worktree list`
// anyway — repo-root's pure-fs `repoIdentity` only says "same repo", not "which one is main".
// Returns null for a main checkout, a single checkout, a non-repo, or any git failure (the pre-#68
// behavior). Otherwise { root, path, branch, show, bare }: the session root, the main worktree's path
// (null when bare), its branch (null when detached/bare) and the unambiguous object spec for its
// committed meta (`refs/heads/<branch>`, or the detached SHA — a short name could be shadowed by a tag).
// (SAFE_REF and REPO_ENV_VARS live with the other constants at the top — same TDZ reason as SHORT_LIVED.)
function repoEnv() {
  const env = { ...process.env };
  for (const k of REPO_ENV_VARS) delete env[k];
  return env;
}
function detectLinkedWorktree(root) {
  const run = (args) => execFileSync('git', ['-C', root, ...args],
    { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, env: repoEnv() });
  try {
    const [gitDir, commonDir] = run(['rev-parse', '--git-dir', '--git-common-dir']).split('\n');
    if (!gitDir || !commonDir) return null;
    const real = (p) => { try { return realpathSync(resolve(root, p)); } catch { return resolve(root, p); } };
    if (real(gitDir) === real(commonDir)) return null;
  } catch { return null; }

  // The first `git worktree list --porcelain` entry is always the main worktree.
  const info = { root, path: null, branch: null, show: null, bare: false };
  try {
    const first = run(['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/)[0].split(/\r?\n/);
    for (const line of first) {
      if (line.startsWith('worktree ')) info.path = line.slice('worktree '.length);
      else if (line.startsWith('branch refs/heads/')) { info.branch = line.slice('branch refs/heads/'.length); info.show = `refs/heads/${info.branch}`; }
      else if (line.startsWith('HEAD ') && !info.show) info.show = line.slice('HEAD '.length);   // detached until a branch line says otherwise
      else if (line === 'bare') info.bare = true;
    }
    if (info.bare) { info.path = null; info.branch = null; info.show = null; }
  } catch { /* unknown main: the STALE (linked worktree) wording still applies without a path */ }
  return info;
}

// meta committed on the main worktree's branch/HEAD; null when unreadable or not a harness meta
// (no harness there, git failure, `{}`/array/version-less JSON). Reads through the session root: refs
// and objects are shared by every worktree of the repo. The main checkout may itself sit on an
// unrelated feature branch — "main" here means whatever that checkout has committed.
function readMainMeta(info) {
  if (!info.show) return null;
  try {
    const raw = execFileSync('git', ['-C', info.root, 'show', `${info.show}:.omp/extensions/harness/harness-meta.json`],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, env: repoEnv() });
    const m = JSON.parse(raw);
    return m && typeof m === 'object' && versionParts(m.version) ? m : null;
  } catch { return null; }
}

// Emit at most once per NOTICE_TTL_MS (marker: .omp/state/harness-hooks-check.json)
// unless --force. Silent when: no `.githooks/` dir, not a git work tree, or
// core.hooksPath already resolves to that directory. Never throws, never exits.
function emitIfHooksInactive(root) {
  const hooksDir = join(root, '.githooks');
  if (!existsSync(hooksDir)) return;

  let top;
  try {
    top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch { return; }
  if (!top) return;

  let configured = '';
  try {
    configured = execFileSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch { /* unset => exit 1 => stays '' */ }
  // A relative hooksPath is resolved by git against the work-tree top. Compare REAL paths:
  // `--show-toplevel` is canonical while `root` may be a symlinked session cwd (review 2026-09-05).
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  if (configured && real(resolve(top, configured)) === real(hooksDir)) return;

  const markerPath = join(root, '.omp/state/harness-hooks-check.json');
  if (noticeThrottled(markerPath)) return;
  writeNoticeMarker(markerPath, { configured: configured || null });

  const state = configured ? `points at \`${configured}\`` : 'is not set';
  // core.hooksPath is repo-common config: in a linked worktree a one-time `git config` covers every worktree,
  // and harness-check must not be suggested there (#68).
  const fix = getLinked()
    ? 'run `git config core.hooksPath .githooks` (local git setting shared by every worktree of this repo — file sync alone cannot carry it)'
    : 'run `git config core.hooksPath .githooks` (local git setting — file sync alone cannot carry it) or /skill:harness-check, whose sync sets it idempotently and verifies the effective value';
  console.log(`HARNESS HOOKS INACTIVE: .githooks/ exists but core.hooksPath ${state}, so the pre-commit/pre-push gates declared in AGENTS.md never run. Before the next commit, ${fix}.`);
}

// Emit at most once per NOTICE_TTL_MS (marker: .omp/state/harness-policy-check.json)
// unless --force. Silent when there is nothing to shadow. Never throws, never exits.
//
// Measured on omp 18.2.5 (`omp -p --no-extensions` marker probes, 2026-09-23):
//   - a `.omp/AGENTS.md` with ANY bytes — content, a single newline, whitespace only — displaces
//     the same-depth root AGENTS.md; only a 0-byte file is ignored by the native provider. The
//     probe therefore keys on size > 0, never on trimmed content (review round 4).
//   - a project `.omp/RULES.md` and the user `~/.omp/agent/RULES.md` are BOTH loaded (the docs'
//     "same rule name RULES, user wins" collision no longer holds), so `.omp/RULES.md` is a valid
//     consumer extension point and is NOT probed.
function emitIfPolicyShadowed(root) {
  if (!existsSync(join(root, 'AGENTS.md'))) return;
  let st;
  try { st = statSync(join(root, '.omp', 'AGENTS.md')); } catch { return; }
  if (!st.isFile() || st.size === 0) return;   // a directory of that name is not a context file

  const markerPath = join(root, '.omp/state/harness-policy-check.json');
  if (noticeThrottled(markerPath)) return;
  writeNoticeMarker(markerPath, { file: '.omp/AGENTS.md' });

  console.log('HARNESS POLICY SHADOWED: `.omp/AGENTS.md` exists, so OMP\'s native provider (priority 100) replaces `AGENTS.md` at the same depth — the harness policy is NOT in this session\'s context. Move its content to `.omp/rules/<project>-context.md` (frontmatter `alwaysApply: true`), delete `.omp/AGENTS.md`, then restart the session (/new) so the policy loads (AGENTS.md "Consumer extension points").');
}

// Selective-commit probe (#139). omp 18.20.1 added `/commit` and the eval `commit` namespace, on by
// default (`commit.enabled: true`). While it is on, the system prompt tells the agent to commit through
// eval `commit` instead of bash `git commit`, which contradicts compr/compush and lands commits that never
// pass the `tool_call bash` layer: the bypass tripwire, the cross-repo guard and the post-commit
// follow-ups (breadcrumb, drift recheck, cycle note) stay silent, the pre-commit hook's pass-time warnings
// are dropped, a `no_verify` commit lands without a session-visible trace, and the reviewer's diff hash
// cannot be computed before the commit (measured 2026-11-18 on 18.22.0 — handoff
// 2026-11-17 §1 C1-C2, §9). Decision (user, 2026-11-18): the harness keeps ONE commit path, bash
// `git commit`, and every checkout switches the feature off (`.omp/config.yml`: `commit.enabled: false`;
// init/migrate write it, this probe reminds). The effective value is read IN the session root
// (ompSetting): native project settings are `<cwd>/.omp/config.yml` with no ancestor walk (omp
// settings.md), so the probe sees exactly what a session started here sees. While it reads `true` the fix
// is emitted on EVERY call — session start, each turn start, after a commit — like HARNESS STALE:
// resolution beats reporting, and a reminder that stops the moment the file is fixed needs no marker.
// Silent when the value is `false`, the key is unknown (omp < 18.20.1), omp is not on PATH, or the call
// fails or times out — none of those is a state to fix here. Any value that is not the boolean `true`
// stays silent. Known limit: a `--config` overlay that re-enables the feature for one session is
// invisible to a separate `omp config` process (residual surface in harness-harness_integration_contract).
// Never throws.
function emitIfSelectiveCommitEnabled(root) {
  if (ompSetting(root, 'commit.enabled') !== true) return;

  // The fix names the KEY, not a block to add: a `.omp/config.yml` that already has a `commit:` mapping
  // (other keys under it) must get `enabled: false` inside it — a second top-level `commit:` would be
  // last-key-wins and silently drop the first mapping's keys (review r1).
  console.log('HARNESS SELECTIVE COMMIT ON: `omp config get commit.enabled` reads `true` in this checkout, so the system prompt routes commits through the eval `commit` namespace instead of bash `git commit` (compr/compush) — that path skips the harness command-layer guards (bypass tripwire, cross-repo guard, post-commit follow-ups) and the reviewer diff hash. Fix: in `.omp/config.yml` of this checkout set `enabled: false` under the top-level `commit:` key (create the key only if it is absent — a second `commit:` mapping would replace the first), then start a new session (/new) so the prompt sentence and the namespace drop out.');
}

// Reviewer-nesting probe (#159). omp 19.4.0 lowered the `task.maxRecursionDepth` default from 2 to 1
// ("Subagents no longer start their own subagents by default"). The 3-pass review needs two generations:
// a depth-0 session spawns the reviewer (depth 1) and the reviewer nest-spawns the adversary panel and
// the code-reviewer (depth 2). omp strips `task` from a child at depth d when `max >= 0 && d >= max`
// (`packages/coding-agent/src/task/executor.ts`, v19.5.1 — `atMaxDepth`), so with a value from 0 to 1
// the reviewer (d = 1) starts without the tool, its Pass 0 returns "no task tool: review NOT performed",
// no heterogeneous review sidecar is produced and review-gate blocks high/critical commits. A negative
// value (no cap) or anything above 1 keeps the topology. The warning uses that same compare, so a
// fractional value is judged the way omp judges it, and the value is the one omp's own getter returns:
// a non-number in the file (`"1"`, `true`, `"-1"`, a list) reads as the default 1 (measured on 19.5.1).
// This repo ships `task.maxRecursionDepth: 2` in `.omp/config.yml`; that file is not synced (the sync
// overwrites and would erase a consumer's own settings), so a consumer learns the fix here. Same contract
// as the selective-commit probe above: read IN the session root, emitted on EVERY call with no marker
// (it stops the moment the file is fixed), silent when the value is not a number, the key is unknown,
// omp is not on PATH, or the call fails or times out. Known limit: `omp config` runs as a separate
// process, so a `--config` overlay is invisible in both directions — a session started with an overlay
// of 2 over a file value of 1 is still reminded, and an overlay of 1 over a file value of 2 is not
// (measured 2026-12-12: under an overlay of 1 a depth-0 session's reviewer had no `task` tool while
// `omp config get` read 2). Never throws.
function emitIfReviewerNestingBlocked(root) {
  const max = ompSetting(root, 'task.maxRecursionDepth');
  if (typeof max !== 'number' || !(max >= 0 && max <= 1)) return;

  // The fix names the KEY, not a block to add, for the reason given in the selective-commit probe.
  console.log(`HARNESS REVIEWER NESTING OFF: \`omp config get task.maxRecursionDepth\` reads \`${max}\` in this checkout (omp 19.4.0+ defaults to 1, and a value that is not a number reads as the default), so a subagent gets no \`task\` tool (at 0 this session cannot spawn one at all): the reviewer cannot spawn Pass 2/3 (adversary panel + code-reviewer) and returns "no task tool: review NOT performed", and review-gate blocks high/critical commits for lack of a review sidecar. Fix: in \`.omp/config.yml\` of this checkout set \`maxRecursionDepth: 2\` under the top-level \`task:\` key (an unquoted number; create the key only if it is absent — a second \`task:\` mapping would replace the first), then start a new session so the setting is loaded.`);
}

// Effective value of one omp setting as a session started in `root` reads it; undefined when unknown.
// ONE `omp config list --json` per gate run answers every config probe. The gate runs at every turn
// start, and a `config get` per key would add a process per probe (list and get both take 0.12 s on
// 19.5.1 — #159 review r1). The answer is `{ "<key>": { "value", "type", "description" } }` holding what
// each setting's getter returns (`cli/config-cli.ts` `handleList`: the same shape in v18.20.1 and
// v19.5.1; a set credential carries `redacted` instead of `value`). JSON, because omp colors its plain
// output under FORCE_COLOR (`config get`: `\e[32mtrue\e[39m`, measured — NO_COLOR does not undo it), which
// a text compare would read as silence (#139 review r1). Undefined when omp is not on PATH, exits non-zero,
// is cut off by the timeout, prints something that is not JSON, or does not list the key. Never throws.
function ompSetting(root, key) {
  if (ompSettingsMemo?.root !== root) {
    ompSettingsMemo = { root, settings: null };
    try {
      const answer = execFileSync('omp', ['config', 'list', '--json'],
        { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: OMP_CONFIG_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: OMP_CONFIG_MAX_BUFFER });
      ompSettingsMemo.settings = JSON.parse(answer) ?? null;
    } catch { /* unreadable: every probe stays silent */ }
  }
  return ompSettingsMemo.settings?.[key]?.value;
}

// omp update probe (#31). A harness defect that only a NEW omp exposes cannot be caught by reading
// release notes in advance (18.1.13 turned an unhandled gate-stdin EPIPE into a session-start crash;
// 18.18.4 retired a provider the adversary panel spawns), so the post-update audit needs a mechanical
// trigger. Compares `omp --version` with the version recorded in .omp/state/omp-version.json:
//   - changed => one HARNESS NOTE (old -> new) and the record moves, so a change is announced once;
//   - no usable record (first run, corrupt file, a value that is not a version) => record only;
//   - omp not runnable, or no version in its output => nothing: no note, no record write.
// The note is still emitted when the record cannot be written (it then repeats at every session
// start — the at-least-once side, like the notice markers below). Never throws, never exits.
//
// Linked worktrees neither note nor record. What the note asks for is per REPO and belongs to the
// main checkout: a consumer's harness-check refuses to sync in a linked worktree (#68), and the
// source repo's friction audit is one per release. A per-worktree record would repeat the same note
// in every long-lived worktree (often long after the audit) while a fresh one starts silent anyway;
// a record shared across worktrees would let an unattended worker session spend the one-shot. Known
// limit: a repo whose main is bare, or whose main checkout never hosts a session, is not notified.
// When git cannot say whether this is a linked worktree, the checkout counts as a main one (the
// notifying side).
//
// Two more limits, both accepted: the read-compare-write is not serialized, so two session starts in
// the same instant can both emit the note; and the version is that of the `omp` on PATH, which after
// an in-place update is not the binary a still-running session was started from.
function emitIfOmpChanged(root, isConsumer) {
  if (getLinked()) return;
  const current = readOmpVersion();
  if (!current) return;

  const recordPath = join(root, '.omp/state/omp-version.json');
  let recorded = null;
  try { recorded = parseOmpVersion(JSON.parse(readFileSync(recordPath, 'utf-8')).version); } catch { /* no record yet, or an unreadable one: first run */ }
  if (recorded === current) return;

  try {
    mkdirSync(dirname(recordPath), { recursive: true });
    writeFileSync(recordPath, JSON.stringify({ version: current, recordedAt: Date.now() }, null, 2));
  } catch { /* ignore record write failure */ }
  if (!recorded) return;

  const next = isConsumer
    ? 'Run /skill:harness-check to pick up any harness changes the source repo has shipped for it.'
    : 'Run /skill:harness-friction to audit the new release against the harness (gates, rules, agents).';
  console.log(`HARNESS NOTE: omp changed ${recorded} -> ${current} since the last session in this checkout. ${next}`);
}

// Version reported by the `omp` on PATH; null when it cannot be run (absent, non-zero exit, timeout)
// or prints no version line.
function readOmpVersion() {
  try {
    return parseOmpVersion(execFileSync('omp', ['--version'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: OMP_VERSION_TIMEOUT_MS, killSignal: 'SIGKILL' }));
  } catch { return null; }
}

// The version in `text`: that of the first `omp/`-prefixed version line, else of the first line
// shaped like a version; null when there is none or the value is implausibly long.
function parseOmpVersion(text) {
  if (typeof text !== 'string') return null;
  const bounded = (version) => (version && version.length <= OMP_VERSION_MAX_LENGTH ? version : null);
  let loose = null;
  for (const line of text.split(/\r?\n/)) {
    const match = OMP_VERSION_LINE_RE.exec(line.trim());
    if (!match) continue;
    if (match[1]) return bounded(match[2]);
    loose ??= match[2];
  }
  return bounded(loose);
}

// Notice window shared by the health probes: true when a marker inside NOTICE_TTL_MS exists and
// --force is absent. A stale, corrupt, or FUTURE-dated marker (wall clock stepped back, or a
// hand-written suppressor) re-emits — same rule as the drift cache above.
function noticeThrottled(markerPath) {
  if (force || !existsSync(markerPath)) return false;
  try {
    const marker = JSON.parse(readFileSync(markerPath, 'utf-8'));
    const age = Date.now() - marker.notifiedAt;
    return Boolean(marker.notifiedAt) && age >= 0 && age < NOTICE_TTL_MS;
  } catch { return false; }
}

function writeNoticeMarker(markerPath, extra) {
  try {
    mkdirSync(dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({ notifiedAt: Date.now(), ...extra }, null, 2));
  } catch { /* ignore marker write failure */ }
}
