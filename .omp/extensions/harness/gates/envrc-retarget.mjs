// envrc-retarget.mjs — helper imported by index.ts (never spawned). #173, decision B.
//
// omp >= 19.3.0 runs a direnv preflight on every bash call (`bash.direnv`, default `auto`)
// and merges an approved `.envrc` into the command's environment, while the call's
// `event.input` stays `{ command }`. A `GIT_DIR` / `GIT_WORK_TREE` that arrives that way is
// invisible to the commit tripwire and the cross-repo guard, so a plain `git commit` in the
// session repo can land in another one (#163 U4, measured on omp 19.7.1). This module makes
// that state visible at session start; it blocks nothing.
//
// Static on purpose:
//   - the file is the one direnv's own lookup picks for the session directory — the NEAREST
//     `.envrc` at or above it (measured with omp's embedded direnv 2.38.2: from
//     `parent/child/grand`, `direnv export` loaded `parent/.envrc`);
//   - only literal assignments to the five names are read. `source_env` / `source_up` /
//     `dotenv`, a name built at run time, `path_add CDPATH …`, a brace-expanded word
//     (`export {GIT_DIR=…,GIT_WORK_TREE=…}`), `read` / `printf -v` into the name, a bare
//     `export NAME` of a value set some other way, and the `.env` route
//     (`load_dotenv`) are not seen; a match inside a string (`echo "GIT_DIR=…"`), a heredoc,
//     a `case` pattern (`GIT_DIR=*)`), after a trailing `#`, or as a one-command prefix is
//     reported all the same;
//   - whether the file is approved (`direnv allow`) and whether `bash.direnv` is `off` are not
//     judged: an unapproved file is one `direnv allow` away from applying, and a `--config`
//     overlay is invisible to anything but the session itself.

import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Variables that point git, or `cd`, somewhere the command line does not say. */
export const RETARGET_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'CDPATH'];

// Two literal shapes. A word of its own — `NAME=` / `NAME+=` at the start of the line or after
// whitespace, a command separator or an opening quote: `export A=1 GIT_DIR=x`,
// `declare -x CDPATH=…`, `use nix; GIT_DIR=x`, `export "GIT_DIR=x"`, `export 'GIT_DIR'=x`. And
// a default assignment, `${NAME=x}` / `${NAME:=x}` (review r1). `$GIT_DIR`, `${GIT_DIR:-x}`,
// `${GIT_DIR+=x}` (an alternative value, review r2), `MY_GIT_DIR=`, `GIT_DIRS=` and
// `--git-dir=` are not assignments to the name.
const NAMES = RETARGET_VARS.join('|');
const ASSIGNMENT_RE = new RegExp(`(?:^|[\\s;&|("'])(${NAMES})["']?\\+?=|\\$\\{(${NAMES}):?=`, 'g');

/** An `.envrc` is a few lines; past this the file is not read (and nothing is reported). */
const MAX_ENVRC_BYTES = 1024 * 1024;

/** The retargeting names `text` (an `.envrc` body) assigns, in RETARGET_VARS order. */
export function retargetVars(text) {
  const found = new Set();
  for (const line of String(text).split('\n')) {
    if (/^\s*#/.test(line)) continue;
    for (const match of line.matchAll(ASSIGNMENT_RE)) found.add(match[1] ?? match[2]);
  }
  return RETARGET_VARS.filter((name) => found.has(name));
}

/** The nearest regular file named `.envrc` at or above `cwd`, or null. */
function nearestEnvrc(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const file = join(dir, '.envrc');
    try {
      const stat = statSync(file);
      if (stat.isFile()) return { file, size: stat.size };
    } catch { /* absent or unreadable here: keep walking up */ }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The session-start warning for a session rooted at `cwd`, or null when the applicable
 * `.envrc` (if any) assigns none of the names. Never throws: a `cwd` that is not a non-empty
 * string (`resolve('')` would be the PROCESS's directory) and a file the read cannot answer for
 * (removed in between) are "nothing to report".
 */
export function envrcRetargetWarning(cwd) {
  if (typeof cwd !== 'string' || !cwd) return null;
  let envrc;
  let vars;
  try {
    envrc = nearestEnvrc(cwd);
    if (!envrc || envrc.size > MAX_ENVRC_BYTES) return null;
    vars = retargetVars(readFileSync(envrc.file, 'utf-8'));
  } catch { return null; }
  if (!vars.length) return null;
  return `HARNESS WARNING: \`${envrc.file}\` assigns ${vars.join(', ')}. ` +
    "omp's bash tool loads an approved `.envrc` into every command (`bash.direnv`), so `git` and `cd` in this session " +
    'may act on another repository, index or directory than the command line says — a plain `git commit` can land outside the session repo. ' +
    'The commit tripwire and the cross-repo guard read the command line only and cannot see it; nothing is blocked. ' +
    'Check `git rev-parse --show-toplevel` before committing, and leave `.envrc` and its direnv approval to the user.';
}
