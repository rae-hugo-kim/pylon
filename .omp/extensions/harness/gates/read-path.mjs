// read-path.mjs — resolve the real local files a `read` / `write` / `edit` call targets.
//
// Imported by index.ts (a helper module, never spawned as a gate). It yields the
// bare file path context-gate later compares an edit against: for a read, the
// file omp reports it read (or, for a result that carries no details at all, the
// path with its selector, `?` query or container member stripped); for a write or
// an edit, the file the tool opens for the path the model authored — hashline
// wrapper removed, `@` / `~` shorthand expanded, an archive or SQLite member reduced
// to its container (#152). Web URLs / internal URIs — not local files worth
// tracking — yield nothing, and a `write` path whose file cannot be told without
// guessing (a second wrapper, a `file://` URL) is refused outright (`mutationRefusal`).
//
// The two failure directions are not symmetric. A form omp accepts that is left
// unstripped logs a phantom path (e.g. "foo.ts:raw"), so a later edit of "foo.ts"
// falsely fails context-gate — annoying, safe. The worse direction marks a file as
// read that never was, or misses the file a write really touches. Where this
// module cannot know what omp did, it records nothing or a phantom.
//
// Mirrored against omp 18.22.0 (reads 2026-11-20, #109; write / edit targets
// 2026-11-21, #152). Sources: `omp://tools/read.md` (selector grammar, modes,
// internal URL registry, result details), `xd://read/sources` (special source
// selectors — the model-facing canon since 18.20.0), `omp://tools/write.md`, and the
// v18.22.0 source: `splitPathAndSel` (packages/tui/src/tools/read.ts +
// line-ranges.ts), `readDetailsLinkPath` (packages/coding-agent/src/tools/read.ts),
// `read-archive.ts`, `unwrapHashlineHeaderPath` (…/tools/hashline-header-path.ts),
// `write.ts` (`#resolveArchiveWritePath`, `#resolveSqliteWritePath`), `expandPath` /
// `resolveToCwd` (…/tools/path-utils.ts), `InternalUrlRouter.normalize`
// (…/internal-urls/router.ts) and pi-edit's `path_policy.rs` (crates/pi-edit/src).
// Forms marked "measured" were run against the live tools on that version. Recheck
// on every omp upgrade; tests/read-selector-oracle holds READ_SELECTOR to a port of
// the splitter and names its two deviations.

import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse, posix, resolve, sep, win32 } from "node:path";

// Line selector grammar (splitPathAndSel, case-insensitive):
//   :raw   :conflicts   :img        (standalone; :img — SVG/SVGZ as PNG, 18.2.9+)
//   :N  :LN  :N-  :N..              (start / open-ended)
//   :A-B  :LA-LB  :A..B             (range; `..` is a forgiving `-` alias)
//   :A+C  :LA+LC                    (count)
//   :-N                             (tail: last N lines)
//   :R1,R2,...                      (comma list; an item is a range chunk or a tail,
//                                    `:1-12,-15` — 18.12.4)
//   :R1,:R2                         (the colon may repeat after a comma, `:1-30,:-30`
//                                    reads as `:1-30,-30` — 18.12.4, measured)
//   :list:raw  |  :raw:list         (raw output, EITHER order)
//   :-N+C  :-N-C                    (accepted by the URL-side splitter only; a local
//                                    `a.md:-6+2` is "not found" (measured). Stripping it
//                                    anyway is safe because a FAILED read is never
//                                    tracked: a single read fails as isError, a list
//                                    read is not tracked at all)
// A range chunk must end in a digit, `.` or `-` (upstream lookbehind): `:50+` is no selector.
// NOT mirrored: the splitter also folds `:1-3,5:10` (a colon between two bare numbers of a
// multi-item list) into `:1-3,5-10`. read.md does not document it; unstripped it degrades
// to a phantom (the safe direction).
const CHUNK = String.raw`L?\d+(?:(?:\.\.|[-+])L?\d*)?(?<=[\d.-])`;
const ITEM = String.raw`(?:${CHUNK}|-\d+)`;
const LIST = String.raw`${ITEM}(?:,:?${ITEM})*`;
export const READ_SELECTOR = new RegExp(
	String.raw`:(?:raw(?::${LIST})?|conflicts|img|${LIST}(?::raw)?|-\d+[-+]\d+)$`,
	"i",
);

/** Longest input the grammar looks at (PATH_MAX). The selector regex is tried from every
 *  `:` (quadratic on a `:1,:1,:1,…` path) and the longer-reading scan in `grammarTarget`
 *  stats one candidate per `:` / `?`, so both need a bound. A bound that covers only
 *  PART of an input would peel part of a selector, or answer "no longer reading exists"
 *  for readings it never looked at — and a longer string can still name a real file once
 *  `resolve` collapses it (r6 review: `./`×2100 + `notes?copy.docx`). So an input longer
 *  than this is not interpreted at all: nothing is recorded. */
const PATH_MAX = 4096;

// Container files: everything after the container's extension addresses something
// INSIDE it — an archive member (`arc.tar:dir/member.json?q=.x`, 18.20.0), a SQLite
// table / row / query (`db.sqlite:table:key`, `db.sqlite?q=SELECT …`), a PDF page image
// (`doc.pdf:page3.png`, 18.13.0). The ledger records the container, the file an edit or
// write would replace. Extension tables: read.md "Archives" / "SQLite databases" /
// "Documents". Version-coupled like the scheme list below: an extension omp adds
// degrades to a phantom until it is listed.
const ARCHIVE_EXTENSIONS =
	String.raw`tar(?:\.(?:gz|bz2|xz|zst|z))?|tgz|tbz2?|txz|tzst|` + // tar family
	String.raw`zip|jar|war|ear|apk|whl|ipa|xpi|vsix|nupkg|cbz|` + // ZIP family
	String.raw`rar|cbr|7z|iso|cab|cpio|rpm|ar|a|lib|deb|lzh|lha|arj|asar|` + // standalone
	String.raw`gz|bz2|xz|zst|z|lzma`; // single-stream
// In an INPUT path the selector follows the extension as `:member` or `?query`.
const INPUT_CONTAINER = new RegExp(String.raw`\.(?:${ARCHIVE_EXTENSIONS}|sqlite3?|db3?|pdf)(?=[:?])`, "gi");
// Followed by `:member` alone. In a path omp REPORTS, `?` is an ordinary file-name
// character and only an ARCHIVE read reports `<archive>:<member>` (read-archive.ts; a
// SQLite or PDF read reports the file itself). In a `write` path a `?` opens no archive
// member either (`parseArchivePathCandidates`).
const ARCHIVE_MEMBER_PREFIX = new RegExp(String.raw`\.(?:${ARCHIVE_EXTENSIONS})(?=:)`, "gi");
// A `write` path into a SQLite database, `db.sqlite:table[:key]`. A `?query` is parsed as
// part of the row address and then refused (`parseSqlitePathCandidates`).
const SQLITE_ROW_PREFIX = /\.(?:sqlite3?|db3?)(?=[:?])/gi;

/** What `path` is on disk — "file", "directory", "special" (FIFO, device, socket) — or
 *  null when nothing is there. Symlinks are followed, as omp's own `stat` does. */
function entryKind(path) {
	try {
		const stat = statSync(path);
		return stat.isFile() ? "file" : stat.isDirectory() ? "directory" : "special";
	} catch {
		return null;
	}
}

/** True when omp's router takes `input` as a URL of a registered scheme — a port of
 *  `InternalUrlRouter.normalize` + `canHandle` (v18.22.0 internal-urls/router.ts):
 *  `scheme://…` of a registered scheme; `local:/x`, the single-slash alias of the one
 *  scheme that declares `singleSlashAlias`; and a path glued in front of `local://`
 *  (`/repo/local://plan.md`, also behind a `?`), unless that prefix is itself
 *  scheme-shaped. The segments are scanned as the router scans them, left to right
 *  without overlap: in `notes/a://local://x.md` the `/` before `local` belongs to
 *  `a://`, so the string is no URL. */
function routedUrl(input) {
	if (REGISTERED_URL.test(input)) return true;
	if (SCHEME_SHAPED_PREFIX.test(input)) return false;
	for (const segment of input.matchAll(PREFIXED_URL_SEGMENT)) {
		if (segment[1].toLowerCase() === "local") return true;
	}
	return false;
}

/** True for a path that names no local file to track: a URL the router takes
 *  (`routedUrl`), a known scheme at the START in either slash form (URI_SCHEME_PREFIX),
 *  or `<file>:conflict://N`, which read and write reduce to the conflict URL
 *  (`recoverConflictUriPrefix`). This is the test for a `read` input and for a path omp
 *  REPORTS; a `write` path has a narrower one (`writeTarget`), an `edit` path its own
 *  (`editTarget`).
 *  `://` anywhere else is file-name text: `notes/a://b.md` is the file `notes/a:/b.md`
 *  (measured). Until #152 any `://` made a path virtual, so neither the gate nor the
 *  ledgers saw such a file.
 *  Function declaration (hoisted) so every ledger entry point below shares ONE guard —
 *  r3: the read and search-anchor paths previously checked only `://`. */
function isVirtualPath(p) {
	return URI_SCHEME_PREFIX.test(p) || routedUrl(p) || PREFIXED_CONFLICT_URL.test(p);
}

/** Absolute path of the file omp's TypeScript tools (read, write) open for `p`. A
 *  relative path is joined to cwd by `path.resolve`, which folds `..` as text. An
 *  ABSOLUTE path reaches the file system as spelled (`resolveToCwd` returns it
 *  untouched), so the kernel resolves each `..` after following symlinks: with
 *  `link -> real/sub`, `/r/link/../x.md` is `/r/real/x.md` — measured for read and for
 *  write, which both report the path as spelled. Folded as text it named `/r/x.md`, a
 *  different file that was never read (#152 item 7). Only a name that is itself a link
 *  is followed: under a symlinked ANCESTOR (`/ws -> /real-ws`, `/ws/src/..`) the textual
 *  parent is the same directory, and keeping its spelling keeps the entry equal to what
 *  a later relative edit resolves to. Where nothing exists to follow (a directory the
 *  write is about to create), the textual parent stands too. The link is resolved by the
 *  system call: Node's own `realpathSync` folds a `..` inside a link's target as text,
 *  the very mistake this function exists to avoid. */
function openedPath(p, cwd) {
	if (!isAbsolute(p)) return resolve(cwd, p);
	let out = parse(p).root;
	for (const part of p.slice(out.length).split(sep)) {
		if (part === "" || part === ".") continue;
		if (part !== "..") {
			out = join(out, part);
			continue;
		}
		try {
			if (lstatSync(out).isSymbolicLink()) out = realpathSync.native(out);
		} catch {
			// nothing on disk at this point, or a dangling link: no parent to follow to
		}
		out = dirname(out);
	}
	return out;
}

/** Local file behind a path omp reported as `resolvedPath`, or null. The reported path
 *  is the file itself, with one exception: an archive member read through a JSON query
 *  or as a PDF is reported as `<archive>:<member>` (read-archive.ts; a plain text member
 *  read reports the archive itself — measured). So when a prefix of the reported path is
 *  an existing archive FILE (omp skips directory candidates), the path may stand for that
 *  archive. It does when exactly one such archive exists and the reported string itself
 *  names nothing on disk; when both exist (`pack.zip` next to a real file named
 *  `pack.zip:x.json`), or several archives do, nothing is recorded.
 *
 *  The reduction trusts the disk at handler time (#152 item 8, kept as a residual). A
 *  plain read of a literal file named `<archive>:<member>` carries no `resolvedPath` and
 *  never comes here (`readTarget`), and beside the archive omp reads the member instead,
 *  or fails when there is none (measured). What is left is a read of such a literal file
 *  that does carry `resolvedPath` — a `?q=` query read while the archive does not exist,
 *  or a literal file that is itself an archive (`a.zip:b.zip`), which omp opens first
 *  even beside `a.zip` (both measured: same details as a member read) — when, before the
 *  handler runs, the literal file is deleted and exactly one archive prefix is on disk.
 *  Refusing the reduction altogether would close that too, at the price of a member read
 *  no longer unlocking the `write` into that archive. */
function reportedTarget(reported, cwd) {
	const self = localFileTarget(reported, cwd);
	if (!self) return null;
	const archives = [];
	for (const match of reported.matchAll(ARCHIVE_MEMBER_PREFIX)) {
		const archive = openedPath(reported.slice(0, match.index + match[0].length), cwd);
		if (entryKind(archive) === "file") archives.push(archive);
	}
	if (archives.length === 0) return self;
	return archives.length === 1 && !existsSync(self) ? archives[0] : null;
}

/** Local file a read path names by GRAMMAR alone, or null — used only for a result
 *  that carries no details. The pick is the earliest container before any `?`, else
 *  the part before the `?` query as it stands, else the path without its line selector
 *  (`data.json?q=.x:1-1` — the selector addresses the query output, so it goes with
 *  the query).
 *
 *  omp does not resolve by grammar alone: it prefers existing literal files and tries
 *  archive / SQLite candidates against the disk, in an order this module does not
 *  reproduce. Each of those alternatives is a LONGER prefix of the path, ending where
 *  a `:` or `?` starts or at the end (`notes?.md`, `pack.zip:x`, `a.md:1-2,` for
 *  `a.md:1-2,:-1`). If one of them exists, the grammar cannot know which file was
 *  read, and nothing is recorded. The scan covers the whole input or does not run:
 *  see PATH_MAX.
 *
 *  Not covered: resolutions that are NOT a prefix of the input — omp's unique-suffix
 *  match (`notes?copy.docx` found as `nested/notes?copy.docx`) and `~` / `@`
 *  expansion. On this path the pick stays a best guess, which is why `readTarget`
 *  confines it to a result without details. */
function grammarTarget(path, cwd) {
	if (path.length > PATH_MAX) return null;
	const query = path.indexOf("?");
	const container = path.matchAll(INPUT_CONTAINER).next().value;
	const pick =
		container && (query < 0 || container.index < query)
			? path.slice(0, container.index + container[0].length)
			: query < 0
				? path.replace(READ_SELECTOR, "")
				: path.slice(0, query);
	for (let end = pick.length + 1; end <= path.length; end++) {
		if (end < path.length && path[end] !== ":" && path[end] !== "?") continue;
		const longer = localFileTarget(path.slice(0, end), cwd);
		if (longer && existsSync(longer)) return null;
	}
	return localFileTarget(pick, cwd);
}

/** Local file a successful `read` call read; "" when there is none to record (a URL
 *  or internal resource, a list read, a result that names no file).
 *
 *  What was read is omp's knowledge, so it is taken from the RESULT, not re-derived
 *  from the input. `details.meta.source` says what kind of thing was read. Only a
 *  source of type `path` is a file read; the file is `details.resolvedPath` when the
 *  read resolved its input (query, SQLite, PDF page, archive, suffix match), else the
 *  source's own value — omp's `readDetailsLinkPath` (v18.22.0 packages/coding-agent/
 *  src/tools/read.ts). The two differ for a PDF page (`doc.pdf:page3.png`): the source
 *  is the rendered screenshot, `resolvedPath` the PDF (`#readPdfPageScreenshot`).
 *
 *  Any other result with details records nothing: a source that is NOT a path (an
 *  internal resource, a URL), a resolved path or a suffix resolution without a path
 *  source (measured: an out-of-range selection, `f.mjs:600-760` on a 494-line file,
 *  returns a notice with `resolvedPath` and no source), and details that say nothing
 *  about the source at all (measured: a failed document conversion returns
 *  `{fileSize}` only). None of them showed the file's content, and guessing the file
 *  from the input is where r1, r2 and r6 each recorded a file that was never read.
 *  (A path source means omp OPENED the file, not that it showed content: a binary-file
 *  notice or a multi-range entirely past the end still carries one and is recorded,
 *  as before.)
 *
 *  The grammar is used only when the result carries NO details at all — not a shape
 *  omp 18.22.0 produces for a successful read (none in a replay of this host's 1,500
 *  most recent session files, 2026-11-20); it keeps a result this module cannot
 *  interpret from silently recording nothing for a plain path.
 *
 *  A LIST read (`a.md;b.md`, or a `,` / whitespace list omp recovered — marked by
 *  `details.displayReadTargets`) records nothing. omp reports the parts but not which
 *  of them it actually displayed (`a.md:99999;b.md` links a.md and prints only "beyond
 *  end of file", measured), and whether a path is a list at all is omp's call
 *  (`db.sqlite?q=SELECT 1; x.md` is one SQL query), so the input is not split here
 *  either. A file read through a list must be read alone before it can be edited —
 *  the same outcome as before #109, when the whole list was logged as one phantom
 *  path. Recording list parts is tracked in #150.
 *
 *  A read addressed through a URL (`isVirtualPath`, also behind the `@` mention marker
 *  omp strips first) stays untracked even when omp reports a local backing file
 *  (`rule://x` -> `.omp/rules/x.md`): reading the resource is not reading that file
 *  for the purposes of editing it. */
export function readTarget(input, details, cwd) {
	const raw = input?.path;
	if (typeof raw !== "string" || !raw || isVirtualPath(raw) || isVirtualPath(expandPath(raw))) return "";
	if (details == null) return grammarTarget(raw, cwd) ?? "";
	if (Array.isArray(details.displayReadTargets)) return "";
	const source = details.meta?.source;
	if (source?.type !== "path" || typeof source.value !== "string") return "";
	// Only a `resolvedPath` can be the `<archive>:<member>` form; a bare path source is the file.
	const { resolvedPath } = details;
	return (typeof resolvedPath === "string" ? reportedTarget(resolvedPath, cwd) : localFileTarget(source.value, cwd)) ?? "";
}

// The 21 schemes omp's router registers (v18.22.0 internal-urls/router.ts, read.md "Internal URLs").
const INTERNAL_SCHEMES =
	"xd|local|memory|artifact|agent|history|mcp|skill|rule|omp|issue|pr|mr|ssh|proc|conflict|attachment|cfg|security|vault|out";

/** Single-slash prefix of a KNOWN virtual scheme — the omp event plumbing
 *  normalizes `xd://retain` to `xd:/retain` (live-observed 2026-07-16,
 *  session-log `xd:/retain`/`xd:/recall`). The allowlist is deliberate (r4):
 *  POSIX permits `:` in path components, so a generic `<word>:/` rejection
 *  silently dropped legitimate files like `pkg:/danger.ts` from BOTH the
 *  pre-edit gate and the ledgers — worse than a phantom entry. An unknown
 *  future virtual scheme in single-slash form degrades to a phantom (the r2
 *  failure class, annoying but safe); extend the list when one appears.
 *  `proc` (job/service control: `write proc://<id>/kill`, `proc://<name>/mode`,
 *  `read proc://`) and `conflict` (write-only merge resolution) were added for
 *  omp 18.3.0 (2026-09-24, #42); `attachment`, `cfg`, `security`, `vault`, `out`
 *  and `mr` complete the 21-scheme built-in registry of omp 18.22.0 (read.md
 *  "Internal URLs", #109) — `cfg` and `vault` are writable, so a normalized
 *  `cfg:/…` must not reach the write ledger. The single-slash form is defensive,
 *  only `xd` has been observed normalized. */
const URI_SCHEME_PREFIX = new RegExp(`^(?:${INTERNAL_SCHEMES}|https?|file):/`, "i");
// `routedUrl`: the router's `splitUrlScheme` test with a registered scheme (`local:/x` is
// rewritten to `local://x` first), its `URL_PREFIX_RE` and its `PREFIXED_URL_SEGMENT_RE`.
const REGISTERED_URL = new RegExp(`^(?:(?:${INTERNAL_SCHEMES})://|local:/)`, "i");
const SCHEME_SHAPED_PREFIX = /^(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:/i;
const PREFIXED_URL_SEGMENT = /[\\/]([a-z][a-z0-9+.-]*):\/\/(?=[^/]|$)/gi;
// `PREFIXED_CONFLICT_URI_RE` (tools/conflict-detect.ts).
const PREFIXED_CONFLICT_URL = /^.+:conflict:\/\/.+$/;

/** Absolute path of a LOCAL file as omp named it — a path it reported, a path in a result
 *  payload, a path it takes without expansion; null for a URL target (`isVirtualPath`).
 *  Virtual resources must never enter read/write ledgers as `<cwd>/xd:/…` garbage
 *  (live-reproduced on omp 17.0.1, 2026-07-16; r2 counterexample session-log:315). A path
 *  the model AUTHORED for write or edit goes through `writeTarget` / `editTarget` instead:
 *  omp expands those before it opens anything. */
export function localFileTarget(p, cwd) {
	if (typeof p !== "string" || p.length === 0 || isVirtualPath(p)) return null;
	return openedPath(p, cwd);
}

/** Shared normalization: a device/tool result `files` array — string paths
 *  (upstream shape) or objects with a path/file field (defensive) — each entry
 *  passes localFileTarget: URI entries inside RESULT payloads must not
 *  re-pollute the ledgers either. [] when absent or misshaped. */
function normalizedFileList(files, cwd) {
	if (!Array.isArray(files)) return [];
	const out = [];
	for (const f of files) {
		const p = typeof f === "string" ? f : (f && typeof f === "object" ? (f.path ?? f.file ?? f.filePath) : null);
		const t = localFileTarget(p, cwd);
		if (t) out.push(t);
	}
	return out;
}

/** Absolute file paths an ast_edit apply wrote. Since omp 19.1.0 the apply is the `resolve`
 *  tool command's record on the bash result (`details.toolCommands[]`, `toolCommandRoute`):
 *  `inner` is `{ action: "apply", reason, sourceToolName: "ast_edit", label,
 *  sourceResultDetails }` and `sourceResultDetails.files` carries the ast_edit apply result
 *  (measured 2026-12-14 on omp 19.6.0, #160). */
export function resolvedAstEditFiles(details, cwd) {
	return normalizedFileList(details?.sourceResultDetails?.files, cwd);
}

/** Absolute file paths on an ast_edit result's own details (`files`) — the files a staged
 *  preview matched (`applied: false`, measured) or a direct apply wrote (`applied: true`). */
export function astEditResultFiles(details, cwd) {
	return normalizedFileList(details?.files, cwd);
}

/** Files an `edit` result says it changed, as omp resolved them — absolute, in sloppy and
 *  hashline mode alike (measured 2026-12-12, omp 19.5.1, #158). A single-file call carries
 *  `{ diff, firstChangedLine, op, path, oldText, newText }`; a multi-file one
 *  `{ diff, firstChangedLine, perFileResults: [{ path, diff, firstChangedLine, op, oldText,
 *  newText }] }`. A rename (`MV`) names the DESTINATION in `path` (and `move`) and the source
 *  in `sourcePath` (measured: `{ op: "update", move: <dest>, sourcePath: <src>, path: <dest> }`
 *  — upstream `toPerFileResult`, `path = moveTo ?? path`), so both are files the call changed.
 *  A failed edit (`isError`) carries `{ diff, errorKind }` and index.ts never routes it here.
 *  [] when nothing is named, so the caller falls back to the authored input. */
export function editResultFiles(details, cwd) {
	if (!details || typeof details !== "object") return [];
	const out = new Set();
	const add = (entry) => {
		for (const p of [entry.sourcePath, entry.path]) {
			const t = localFileTarget(p, cwd);
			if (t) out.add(t);
		}
	};
	add(details);
	if (Array.isArray(details.perFileResults)) {
		for (const r of details.perFileResults) {
			// A grouped run can return a non-error result whose per-file entry failed
			// (`{ path, diff: "", isError: true }` — v19.5.1 grouped runner): nothing was written there.
			if (r && typeof r === "object" && r.isError !== true) add(r);
		}
	}
	return [...out];
}

/** Local files a grep/ast_grep result certified with `[path#TAG]` edit anchors.
 *  omp mints a whole-file snapshot per rendered file (grep.md: recordFileSnapshot)
 *  and its edit tool accepts those tags as anchors ("from your latest read/search"),
 *  so context-gate must treat them as read — otherwise a grep-anchored edit
 *  false-blocks (live-reproduced on omp 16.3.12, 2026-07-09).
 *
 *  Primary source: details.files — absolute path strings on BOTH grep and ast_grep,
 *  single and grouped multi-file results alike (measured on omp 16.3.12). Any array
 *  there is trusted as-is, including empty (no matches -> nothing anchored).
 *  Fallback (details.files absent/misshaped): bracketed `[path#TAG]` headers in the
 *  result text — the single-file output form. Grouped tree headers (`## file.ts#TAG`)
 *  are deliberately NOT reconstructed: directory-stack parsing is format-coupled and
 *  a wrong join would track the WRONG file (loosening the gate), while under-tracking
 *  merely keeps the old strictness. Internal URIs (`://`) never track — virtual
 *  resources don't mint editable anchors. The path may itself contain `#` (yadm
 *  `config##Linux`; hashline headers accept it since omp 18.4.1) — the tag is the
 *  LAST `#`-segment. */
const SEARCH_ANCHOR_HEADER = /^\[([^\]]+)#[0-9A-Fa-f]{4,}\]\s*$/;

/** Paths of the `[path#TAG]` header lines in `text`. A line ends at `\n` alone, as in
 *  omp's output and in its patch parser. Matched over the whole text with the `m` flag,
 *  JavaScript also started a line after U+2028, U+2029 and a lone CR, so
 *  `12:…\u2028[victim.md#1A2B]` INSIDE a displayed line read as a header and marked an
 *  unread file as read (#152 item 5). */
function headerPaths(text) {
	const paths = [];
	for (const line of text.split("\n")) {
		const header = SEARCH_ANCHOR_HEADER.exec(line);
		if (header) paths.push(header[1]);
	}
	return paths;
}

/** Rust's `char::is_whitespace` — what pi-edit trims (`str::trim`): U+0085 is whitespace
 *  there and not in JavaScript, U+FEFF the other way round. One class for the trailing trim
 *  of `editTarget`, the header trim of `sloppyOpenPaths` and its `all`-flag test. The trim
 *  is an index walk, not a regex: an unanchored `WS+$` alternative re-scanned every run of
 *  whitespace inside a header line, O(k²) in its length (review r4: a 100 KB header 4 s). */
const RUST_WHITESPACE = /[\t-\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;
function rustTrim(s) {
	let start = 0;
	let end = s.length;
	while (start < end && RUST_WHITESPACE.test(s[start])) start++;
	while (end > start && RUST_WHITESPACE.test(s[end - 1])) end--;
	return start === 0 && end === s.length ? s : s.slice(start, end);
}

/** The form of an `edit` payload, as the tool decides it from the first non-blank line: a
 *  sloppy section list (`@@:open` / `@@:begin`), an update patch (`*** Begin Patch` or a
 *  bare `*** Update File:`), else hashline. The sloppy tool refuses a hashline payload and
 *  the hashline tool refuses a sloppy or patch one WITHOUT a `[path#TAG]` header — but it
 *  accepts leading text before its first header (`*** Begin Patch\n[a#TAG]…`, `note\n[a#TAG]…`
 *  and even a sloppy section with a hashline header in its body all stage `a` on the native
 *  inspector), so hashline headers are read whatever the form, and the sloppy / patch readers
 *  run for their own form only. A blank line before the form marker is a line of Rust
 *  whitespace (NBSP, U+0085, U+3000, VT, FF, U+2028, a stray CR — measured: each is skipped,
 *  a BOM line is not); the reader is chosen by form, not by the session's mode the gate
 *  cannot see. The blank-line prefix is linear: its inner class excludes `\n`, so each
 *  iteration consumes exactly one line — with `\n` inside the class a payload of N blank lines
 *  that then fails the marker backtracked ~2^N ways (review r3: 26 lines 0.5 s, 30 lines 50 s). */
const RUST_WHITESPACE_IN_LINE = /[\t\u000B-\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;
const BLANK_LINES = `(?:${RUST_WHITESPACE_IN_LINE.source}*\\n)*`;
const SLOPPY_FORM = new RegExp(`^${BLANK_LINES}@@:(?:begin(?=\\r?\\n|$)|open(?= |\\r?\\n|$))`);
const PATCH_FORM = new RegExp(`^${BLANK_LINES}\\*{3} (?:Begin Patch(?=\\r?\\n|$)|Update File: )`);

/** Paths of the `@@:open <path>` file headers of a sloppy edit payload — the default
 *  `edit.mode` since omp 19.5.0, whose `edit` call carries only `input` (no `path`/`paths`;
 *  measured 2026-12-12 on 19.5.1, #158). Mirrors the native header parser (v19.5.1
 *  crates/edit/src/modes/sloppy/parse.rs; cross-checked line by line against the native
 *  inspector `editInspect("sloppy", …)` and against the tool, see tests):
 *    - a header is a line that starts at column zero with `@@:open` and ONE SPACE; the path is
 *      the rest, trimmed as Rust trims (`@@:open   c.txt  ` edits c.txt; `@@:open \u0085c.txt`
 *      edits c.txt; `@@:open \uFEFFc.txt` edits the file named `\uFEFFc.txt`); `@@:open\td.txt`
 *      and an indented or upper-case header are "Missing file target". An escaped row
 *      `\@@:open …` is body text.
 *    - a path that starts with `"` is a JSON string literal (`@@:open "d.txt"` edits d.txt);
 *      one whose last Rust-whitespace-separated word is `all` (any case) is refused ("does
 *      not take an all flag") — no file; `x\uFEFFall` is a file.
 *    - the scan stops at an exact `@@:end` line (`@@:end ` with a trailing space is not one):
 *      text after it is refused ("Unexpected text after the end of the patch"). A
 *      `*** Update File:` or `*** End Patch` row inside a section is body text.
 *  Lines are split on `\n` alone, as in `headerPaths`: a `\r`-terminated line still parses
 *  (CRLF), U+2028 inside a row does not start one (#152 item 5). The path is then resolved as
 *  pi-edit resolves every authored path (`editTarget`): `@@:open [a.txt#1A2B]` edited a.txt,
 *  `@@:open file:///tmp/x` opened /tmp/x, `@@:open local://plan.md` opened nothing even with a
 *  `local:/plan.md` on disk (all measured with the tool). */
const SLOPPY_OPEN = "@@:open ";
const SLOPPY_END = /^@@:end\r?$/;
const SLOPPY_ALL_FLAG = new RegExp(`(?:^|${RUST_WHITESPACE.source})all$`, "i");
function sloppyOpenPaths(text) {
	const paths = [];
	for (const line of text.split("\n")) {
		if (SLOPPY_END.test(line)) break;
		if (!line.startsWith(SLOPPY_OPEN)) continue;
		const raw = rustTrim(line.slice(SLOPPY_OPEN.length));
		if (raw.length === 0 || SLOPPY_ALL_FLAG.test(raw)) continue;
		if (raw[0] !== '"') {
			paths.push(raw);
			continue;
		}
		let quoted;
		try { quoted = JSON.parse(raw); } catch { continue; }
		if (typeof quoted === "string" && quoted.length > 0) paths.push(quoted);
	}
	return paths;
}

/** Paths of the `*** Update File: <path>` sections of an update patch — the second form
 *  the sloppy tool applies (v19.5.1 `SloppyEngine::stage` tries `update_patch::parse`
 *  first; measured with the tool: `*** Begin Patch` + one or two `*** Update File:` sections
 *  + `*** End Patch` edited unread files, and so did a bare `*** Update File:` payload that
 *  ends in `*** End Patch`). The header is exact — column zero, `*** Update File:` in that
 *  case and spacing, one space, then the path as written up to the line end: the tool keeps
 *  the string verbatim and refuses one with whitespace at either end, a quoted one is a file
 *  named with the quotes, and `x all` is a file (all on the native inspector). `*** Add
 *  File:`, `*** Delete File:` and `*** Move to:` are refused in sloppy mode ("Sloppy patches
 *  cannot move files"); text after `*** End Patch` is refused. Over-reading a header the
 *  tool refuses only gates a file it would not write. */
const UPDATE_FILE = "*** Update File: ";
const PATCH_END = "*** End Patch";
function updateFilePaths(text) {
	const paths = [];
	for (let line of text.split("\n")) {
		if (line.endsWith("\r")) line = line.slice(0, -1);
		if (line === PATCH_END) break;
		if (line.startsWith(UPDATE_FILE) && line.length > UPDATE_FILE.length) paths.push(line.slice(UPDATE_FILE.length));
	}
	return paths;
}

/** The file paths an `edit` payload names (#158): the hashline `[path#TAG]` headers anywhere
 *  in it (the hashline tool takes them behind leading text), plus the `@@:open` headers of a
 *  sloppy section list or the `*** Update File:` headers of an update patch, by form. A path
 *  read from a row the tool treats as body text gates a file the call does not change —
 *  fail-closed. Exported for the native-inspector oracle test. */
export function editInputPaths(text) {
	const paths = headerPaths(text);
	// loops, not `push(...)`: a spread over a payload of 10^5+ headers exceeds the engine's
	// argument limit (RangeError), and the tool_call adapter fails OPEN on an exception (r4)
	const more = SLOPPY_FORM.test(text) ? sloppyOpenPaths(text) : PATCH_FORM.test(text) ? updateFilePaths(text) : [];
	for (const p of more) paths.push(p);
	return paths;
}

export function searchTrackTargets(details, text, cwd) {
	const out = new Set();
	const files = details?.files;
	if (Array.isArray(files)) {
		for (const f of files) {
			if (typeof f === "string" && f && !isVirtualPath(f)) out.add(resolve(cwd, f));
		}
		return [...out];
	}
	if (typeof text !== "string" || !text) return [];
	for (const path of headerPaths(text)) {
		if (!isVirtualPath(path)) out.add(resolve(cwd, path));
	}
	return [...out];
}

/** What omp's search tools make of ONE `paths` entry before resolving it — a port of the
 *  v19.6.0 bundle's search-path resolver (`a3` → `ise` → `Udt` → `Ar`, the same recovery the
 *  `read` tool applies to a list). The entry is trimmed and one pair of surrounding double
 *  quotes comes off (`xf`). An entry with no separator — `,`, `;` or whitespace outside `{…}`
 *  and not escaped by `\` — is one path. So is an entry that exists on disk as written
 *  (`lstat`; an error other than ENOENT/ENOTDIR/ENAMETOOLONG also keeps it whole). Otherwise
 *  the first split that satisfies its own rule wins: by `;` (no part need exist), by `,`
 *  (some part's base path exists), by whitespace, then by any of the three (every part's
 *  base path exists; a part with a glob character but no slash that does not START with the
 *  glob character stops these two). A part's base path is the path up to its first glob
 *  segment; a URL part counts as existing. The parts are trimmed and unquoted again and
 *  empty ones dropped; a split that leaves one part is used only when it dropped an empty
 *  one. Measured 2026-12-14 on 19.6.0: `--paths "a.ts,b.ts"`, `"a.ts;b.ts"`,
 *  `"a.ts b.ts"` each rewrote both files and `" a.ts"` the one — while the gate, judging
 *  the literal string, saw a path that does not exist and let them through (review r2).
 *  Null when the entry is one path. Selectors (`path:sel`) are not modelled: omp keeps an
 *  entry whole when its selector-less path exists, which this port does not test. */
const GLOB_CHARS = /[*?[{]/;
const SEPARATOR = { comma: /,/, semicolon: /;/, whitespace: /\s/, mixed: /[,;\s]/ };
function separatorIndex(text, kind, from = 0) {
	if ((kind === "semicolon" || kind === "comma") && text.indexOf(kind === "semicolon" ? ";" : ",", from) < 0) return -1;
	let depth = 0;
	for (let i = from; i < text.length; i++) {
		const ch = text[i];
		if (ch === "\\" && i + 1 < text.length) {
			i++;
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") {
			if (depth > 0) depth--;
		} else if (depth === 0 && SEPARATOR[kind].test(ch)) return i;
	}
	return -1;
}
function unquoteTrim(entry) {
	const t = entry.trim();
	return t.length > 1 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}
const MISSING = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG"]);
/** omp `XP`: the part's base path (up to its first glob segment) exists; a URL always does. */
function basePathExists(part, cwd) {
	if (isVirtualPath(part)) return true;
	const segments = part.replace(/\\/g, "/").split("/");
	const firstGlob = segments.findIndex((s) => GLOB_CHARS.test(s));
	const base = firstGlob === -1 ? part : firstGlob === 0 ? "." : segments.slice(0, firstGlob).join("/");
	try {
		statSync(resolve(cwd, base));
		return true;
	} catch (err) {
		return !(err && err.code === "ENOENT") && !(err && err.code === "ENAMETOOLONG");
	}
}
function splitParts(text, kind, requirement, cwd) {
	const raw = [];
	let start = 0;
	for (let i = separatorIndex(text, kind); i >= 0; i = separatorIndex(text, kind, start)) {
		raw.push(text.slice(start, i));
		start = i + 1;
	}
	raw.push(text.slice(start));
	if (raw.length < 2) return null;
	const parts = raw.map(unquoteTrim).filter((p) => p.length > 0);
	if (parts.length === 0 || (parts.length < 2 && raw.length === parts.length)) return null;
	if ((kind === "whitespace" || kind === "mixed") && parts.some((p) => GLOB_CHARS.test(p) && !/[/\\]/.test(p) && !/^[*?[{]/.test(p))) return null;
	if (requirement !== "none") {
		const exists = parts.map((p) => basePathExists(p, cwd));
		if (!(requirement === "all" ? exists.every(Boolean) : exists.some(Boolean))) return null;
	}
	return parts;
}
export function pathListParts(entry, cwd) {
	const text = unquoteTrim(entry);
	if (separatorIndex(text, "mixed") < 0) return null;
	try {
		lstatSync(resolve(cwd, text));
		return null;
	} catch (err) {
		if (!(err && MISSING.has(err.code))) return null;
	}
	return splitParts(text, "semicolon", "none", cwd)
		?? splitParts(text, "comma", "some", cwd)
		?? splitParts(text, "whitespace", "all", cwd)
		?? splitParts(text, "mixed", "all", cwd);
}

/** Local paths an `ast_edit` call names in `input.paths` — the parsed structured arguments
 *  of the tool, whether it ran as a bash tool command (omp >=19.1.0: the nested `tool_call`
 *  carries `{ ops, paths }`, measured 2026-12-14 on 19.6.0, #160) or as an ordinary tool.
 *  Each entry is read as omp reads it: trimmed, unquoted, and split into the list omp
 *  recovers from it (`pathListParts`) — a list entry gated as one literal string named a
 *  path that does not exist and let every listed file through (review r2). Globs and
 *  directories pass through unchanged — context-gate allows a path that does not exist
 *  and judges an existing directory like a file (the semantics the top-level ast_edit
 *  input.paths always had). */
export function astEditCallPaths(input, cwd) {
	const paths = input && typeof input === "object" ? input.paths : null;
	if (!Array.isArray(paths)) return [];
	const out = [];
	for (const entry of paths) {
		if (typeof entry !== "string") continue;
		for (const p of pathListParts(entry, cwd) ?? [unquoteTrim(entry)]) {
			// The head of each part is expanded as omp's search tools expand it before they
			// resolve it (`kh` = `expandPath`, then the WSL drive mount) — `@/abs/x.ts`, `~/x.ts`,
			// a Unicode space; gated as written, `@/abs/x.ts` named `<cwd>/@/abs/x.ts`, which
			// does not exist, and the unread `/abs/x.ts` was rewritten (review r3 C4).
			const expanded = wslMount(expandPath(p));
			const t = routedUrl(expanded) ? null : localFileTarget(expanded, cwd);
			if (t) out.push(t);
		}
	}
	return out;
}

/** `path` without a copied hashline wrapper. `write` accepts a copied header as its
 *  path (write.md: "A copied `[path#TAG]` wrapper is accepted and removed") and unwraps
 *  it BEFORE deciding what the target is — a wrapped device address still dispatches
 *  the device (`[xd://recall#1A2B]`, measured). This is a port of omp 18.22.0
 *  `unwrapHashlineHeaderPath` (packages/coding-agent/src/tools/hashline-header-path.ts):
 *  after trailing whitespace is dropped, the string must be `[PATH]` or `[PATH#XXXX]`
 *  with a 4-hex tag; a valid tag lets PATH contain `#`, and without one PATH must not.
 *  Anything else — a 5-hex tag, leading whitespace, a trailing selector — stays a
 *  literal file name (all measured). Unmirrored, `[src/foo.ts#1A2B]` resolved to a path
 *  that does not exist, so context-gate judged it a new file and let an unread
 *  `src/foo.ts` be overwritten, and the ledgers then recorded the wrapper instead of the
 *  file. `trimmed` is the caller's: what counts as trailing whitespace differs between
 *  JavaScript (`write`) and Rust (`edit`, see `editTarget`). */
const WRAPPER_TAG = /#[0-9A-Fa-f]{4}$/;
function unwrapHeader(path, trimmed = path.trimEnd()) {
	if (trimmed.length < 2 || trimmed[0] !== "[" || trimmed[trimmed.length - 1] !== "]") return path;
	const inner = trimmed.slice(1, -1);
	const tag = WRAPPER_TAG.exec(inner);
	const unwrapped = tag ? inner.slice(0, tag.index) : inner;
	return unwrapped.length === 0 || (!tag && unwrapped.includes("#")) ? path : unwrapped;
}

/** Path a `write` call addresses, hashline wrapper removed — the string omp routes
 *  (URL or file, device dispatch). */
function writePath(input) {
	const path = input?.path ?? input?.file_path ?? input?.filePath;
	return typeof path === "string" ? unwrapHeader(path) : path;
}

/** What omp's TypeScript tools make of the head of a path before resolving it — a port
 *  of `expandPath` (v18.22.0 packages/coding-agent/src/tools/path-utils.ts), used here
 *  for `write` targets and for the URL test on a `read` input. A stray leading `:` before
 *  a path shape is dropped; so is a leading `@` mention marker before `/`, `~`, a Windows
 *  absolute path or a router URL; Unicode spaces become plain spaces; a leading `~` is
 *  the home directory, the rest appended as text (`~//x` is `<home>//x`), and `~name` is
 *  `<home>/name`. Unmirrored, `write @/abs/file.md` was gated as `<cwd>/@/abs/file.md`,
 *  which does not exist, and the unread `/abs/file.md` was overwritten (measured, #152
 *  item 2). `edit` has its own rules: `editTarget`.
 *  Not mirrored: `file://` (omp turns it into a path with its runtime's URL parser; a
 *  `write` path of that shape is refused, see `unresolvableWrite`) and the parts that act
 *  on native Windows only (extended-length `\\?\` prefixes, MSYS `/c/…` drive aliases). */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
function expandPath(path) {
	let p = /^:(?=[/\\~]|\.\.?[/\\]|[A-Za-z]:)/.test(path) ? path.slice(1) : path;
	if (p[0] === "@") {
		const rest = p.slice(1);
		if (rest[0] === "/" || rest === "~" || rest.startsWith("~/") || win32.isAbsolute(rest) || routedUrl(rest)) p = rest;
	}
	p = p.replace(UNICODE_SPACES, " ");
	if (p === "~") return homedir();
	if (p.startsWith("~/") || p.startsWith("~\\")) return homedir() + p.slice(1);
	return p[0] === "~" ? join(homedir(), p.slice(1)) : p;
}

/** Under WSL, `write` maps a Windows drive path to the drive's mount: `C:\Users\me\f.md`
 *  is `/mnt/c/Users/me/f.md` (`normalizeWindowsDriveAliasPath` -> `windowsPathToWslMount`,
 *  `isWsl`). pi-edit leaves this out on purpose, so `edit` keeps the literal name. */
function wslMount(p) {
	if (process.platform !== "linux" || !(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP)) return p;
	const drive = /^([A-Za-z]):[\\/](.*)$/.exec(win32.normalize(p.trim()));
	return drive ? posix.join("/mnt", drive[1].toLowerCase(), ...drive[2].split("\\").filter(Boolean)) : p;
}

const SQLITE_MAGIC = "SQLite format 3\0";
/** True when the regular file `path` starts with the SQLite header (omp `isSqliteFile`). */
function isSqlite(path) {
	let fd;
	try {
		fd = openSync(path, "r");
		const head = Buffer.alloc(SQLITE_MAGIC.length);
		return readSync(fd, head, 0, head.length, 0) === head.length && head.toString("latin1") === SQLITE_MAGIC;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Why the file a `write` to `path` (wrapper already removed once) opens cannot be told
 *  from the string, or null. Two shapes, both measured on omp 18.22.0:
 *    - a second wrapper. omp unwraps once before it routes the target and once more for
 *      the path it opens (`resolvePlanPath`), and what it refuses at the top level it
 *      writes behind the second wrapper: `write [[rule://x]]` overwrites the read-only
 *      scheme's backing file `.omp/rules/x.md`, which this module cannot name;
 *    - a `file://` URL, which omp turns into a path with Bun's URL parser. Node's parser
 *      reads `file:///a:b/../tmp/x` as `/a:b/tmp/x` where Bun reads `/tmp/x`, and a
 *      malformed escape throws in one and stays text in the other. omp refuses a
 *      top-level `file://` on one line only, and not at all behind a second wrapper.
 *  Mirroring these went wrong twice (#152 reviews r2 and r4), so such a call is refused
 *  instead (user decision 2026-11-23): `mutationRefusal` blocks it at tool_call, and
 *  `writeTarget` names no file for it. */
function unresolvableWrite(path) {
	if (unwrapHeader(path) !== path) return "is wrapped in [ ] twice";
	return /^file:\/\//i.test(path) ? "is a file:// URL" : null;
}

/** File a `write` to `path` (wrapper already removed once) creates or replaces; null
 *  when it writes no local file this module can name. omp decides in this order
 *  (write.ts `execute`):
 *    1. a URL goes to its handler — a router URL, or `<file>:conflict://N`. The
 *       single-slash spelling of a registered scheme counts as well: the event plumbing
 *       shows a dispatched `xd://retain` as `xd:/retain` (observed 2026-07-16). omp
 *       itself refuses that spelling, but only on one line (its test is `^scheme:/.*$`),
 *       so a path with a line break in it is a file name;
 *    2. `archive.ext:member` rewrites the ARCHIVE — the longest prefix that exists and is
 *       not a directory, else the shortest, which omp creates;
 *    3. `db.sqlite:table[:key]` changes the DATABASE — the longest prefix that is an
 *       existing SQLite file — unless an existing prefix is some other kind of file,
 *       which makes the whole string a plain file name;
 *    4. anything else is a plain file.
 *  Every path it then opens — the plain file, each candidate — is expanded and resolved
 *  by `resolvePlanPath` (`file` below; the second unwrap it also does never applies
 *  here: `unresolvableWrite` has turned a wrapped path away, and a candidate ends in its
 *  extension, never in `]`). Gated as the literal string, `arc.tar:member.json` named a
 *  file that does not exist, so an unread `arc.tar` was rewritten (measured, #152 item 1).
 *  The disk is consulted the way omp consults it. What omp refuses is judged as the file
 *  it WOULD have opened — `pkg://x`, `https://x`, a read-only archive format, a missing
 *  database, a special file, a `?query`: the gate then judges a file nothing is written
 *  to, never a file other than the one written. */
const EVENT_URL = new RegExp(`^(?:${INTERNAL_SCHEMES}):/.*$`, "i");
function writeTarget(path, cwd) {
	if (typeof path !== "string" || path.length === 0 || unresolvableWrite(path)) return null;
	if (routedUrl(path) || EVENT_URL.test(path) || PREFIXED_CONFLICT_URL.test(path)) return null;
	const file = (p) => {
		const expanded = wslMount(expandPath(p));
		// `@local://x` is a URL once the `@` is off: omp throws, nothing is written
		return routedUrl(expanded) ? null : openedPath(expanded, cwd);
	};
	const prefixes = (pattern) =>
		[...path.matchAll(pattern)].map((match) => file(path.slice(0, match.index + match[0].length))).reverse();
	const archives = prefixes(ARCHIVE_MEMBER_PREFIX);
	if (archives.length > 0) {
		if (archives.includes(null)) return null;
		return archives.find((archive) => ["file", "special"].includes(entryKind(archive))) ?? archives.at(-1);
	}
	const databases = prefixes(SQLITE_ROW_PREFIX);
	if (databases.includes(null)) return null;
	let plainName = false;
	for (const database of databases) {
		const kind = entryKind(database);
		if (kind === "special" || (kind === "file" && isSqlite(database))) return database;
		if (kind === "file") plainName = true;
	}
	return databases.length > 0 && !plainName ? databases.at(-1) : file(path);
}

/** pi-edit `percent_decode` (path_policy.rs): `%XX` pairs become bytes and the result
 *  must be UTF-8; null where it fails. A pair is parsed by `u8::from_str_radix`, which
 *  takes a leading `+` — `%+1` is the byte 0x01, where `decodeURIComponent` throws. */
function percentDecode(value) {
	const bytes = Buffer.from(value);
	const out = [];
	for (let i = 0; i < bytes.length; i++) {
		if (bytes[i] !== 0x25) {
			out.push(bytes[i]);
			continue;
		}
		const pair = bytes.toString("latin1", i + 1, i + 3);
		if (!/^[+0-9A-Fa-f][0-9A-Fa-f]$/.test(pair)) return null;
		out.push(Number.parseInt(pair.replace("+", "0"), 16));
		i += 2;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(out));
	} catch {
		return null;
	}
}

/** File an `edit` of `path` changes; null for a URL target. `edit` paths are resolved by
 *  pi-edit (v18.22.0 crates/pi-edit/src/path_policy.rs `resolve`), not by the TypeScript
 *  helpers, for every path the model authored — a direct `path` in replace / patch mode
 *  as much as a hashline header. Step by step, as there:
 *    - `unwrap_hashline_header_path`: one copied `[path#TAG]` wrapper comes off. Trailing
 *      whitespace is Rust's (`trim_end`: U+0085 counts, U+FEFF does not).
 *    - `address`, on that string minus one leading `@`: a known scheme followed by `:/`
 *      is a URL or is refused; `file://` is a path. pi-edit has neither the path-prefixed
 *      `local://` rewrite nor the conflict-prefix one, so those two shapes are files here.
 *    - `expand_path`: a leading `:` goes before `/`, `\`, `~`, `./`, `../` or a drive
 *      (`X:`); a leading `@` before `/`, `\`, `~`, `~/` or a drive; Unicode spaces become
 *      plain; `file://` is percent-decoded when it decodes (`percentDecode`); a `\\?\`
 *      verbatim prefix with a plain spelling is dropped; `~` is the home directory and
 *      what follows `~/` is
 *      JOINED to it, so an absolute rest replaces it — `~//tmp/x` is `/tmp/x`, where
 *      `write` opens `<home>/tmp/x`.
 *    - `lexical_normalize`: `..` is folded as text, in an absolute path too, and a path
 *      of slashes only is the cwd. A path that expands to nothing names no file.
 *  Taken as the literal string, a direct path `[src/foo.ts#1A2B]` named a file that does
 *  not exist and an unread `src/foo.ts` was edited (#152 item 4). */
// RUST_WHITESPACE: the Rust `is_whitespace` class, defined with the sloppy header reader above.
function editTarget(path, cwd) {
	if (typeof path !== "string") return null;
	let end = path.length;
	while (end > 0 && RUST_WHITESPACE.test(path[end - 1])) end--;
	const display = unwrapHeader(path, path.slice(0, end));
	const address = display[0] === "@" ? display.slice(1) : display;
	if (URI_SCHEME_PREFIX.test(address) && !/^file:\/\//i.test(address)) return null;
	let p = /^:(?:[/\\~]|\.\.?\/|[A-Za-z]:)/.test(display) ? display.slice(1) : display;
	if (/^@(?:[/\\]|~$|~\/|[A-Za-z]:)/.test(p)) p = p.slice(1);
	p = p.replace(UNICODE_SPACES, " ");
	if (/^file:\/\//i.test(p)) p = percentDecode(p.slice(7)) ?? p; // on failure pi-edit keeps the string, still a path
	p = p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
	if (p === "~") p = homedir();
	else if (p.startsWith("~/") || p.startsWith("~\\")) p = resolve(homedir(), p.slice(2));
	else if (p[0] === "~") p = resolve(homedir(), p.slice(1));
	if (p.length === 0) return null;
	return /^\/+$/.test(p) ? cwd : resolve(cwd, p);
}

/** Absolute file targets a mutating tool call touches (plain file tools).
 *  Lives here (not index.ts) so the URI-scheme guard is test-fixed. The payload
 *  fallback reads the headers of the payload's form (`editInputPaths`, #158): hashline
 *  `[path#TAG]` (SEARCH_ANCHOR_HEADER — same grammar as search anchors), sloppy
 *  `@@:open <path>`, or update-patch `*** Update File: <path>`. */
export function editTargets(toolName, input, cwd) {
	if (!input) return [];
	if (toolName === "write") {
		const t = writeTarget(writePath(input), cwd);
		return t ? [t] : [];
	}
	if (toolName === "edit") {
		const targets = new Set();
		const add = (path) => {
			const t = editTarget(path, cwd);
			if (t) targets.add(t);
		};
		// Direct path field (find/replace-style edit tools)...
		add(input.path ?? input.file_path ?? input.filePath);
		// ...native parsed-target list — OMP >=16.1.17 exposes every parsed hashline
		// target as input.paths (single-file calls also set input.path above)...
		if (Array.isArray(input.paths)) {
			for (const p of input.paths) add(p);
		}
		// ...and the file headers of the payload itself, as a fallback for hosts that don't
		// expose parsed targets: hashline `[path#TAG]` headers (note an `MV DEST` op row names
		// its destination outside any header; only a host-provided input.paths that carries
		// the DEST tracks it — the header fallback sees the source file only), and the headers
		// of the two forms the sloppy tool applies — `@@:open <path>` sections and
		// `*** Update File: <path>` patches — which are the ONLY place a sloppy call (omp
		// >=19.5.0 default) names its files: it has no `path`/`paths` at all (#158).
		if (typeof input.input === "string") {
			for (const p of editInputPaths(input.input)) add(p);
		}
		return [...targets];
	}
	return [];
}

/** Reason a mutating call must be refused before any file is judged, or null: a
 *  `write` whose path does not say which file omp would open (`unresolvableWrite`).
 *  index.ts blocks the call with this text at tool_call; it quotes the path as authored. */
export function mutationRefusal(toolName, input) {
	const path = toolName === "write" ? writePath(input) : null;
	const why = typeof path === "string" ? unresolvableWrite(path) : null;
	if (!why) return null;
	const authored = JSON.stringify(String(input.path ?? input.file_path ?? input.filePath).slice(0, 200));
	return `HARNESS BLOCK: write path ${authored} ${why} — the harness cannot tell which file omp would open. Pass the plain path.`;
}

/** tool_call-side pre-edit gate targets. `ast_edit` names its files in `input.paths`
 *  (`astEditCallPaths`) — its targets MUST context-gate (read-before-edit) exactly like
 *  an `edit`/`write` path, nested in bash or not. */
export function mutationCallTargets(toolName, input, cwd) {
	if (toolName === "ast_edit") return astEditCallPaths(input, cwd);
	return editTargets(toolName, input, cwd);
}

/** Ledger route of ONE tool-command record — a bash result's `details.toolCommands[]` entry
 *  (omp >=19.1.0: `{ tool, mode, exitCode, args, tier, inner }`, `inner` = the tool's own
 *  result details, absent when the command was blocked or failed — measured 2026-12-14 on
 *  19.6.0, #160), or the same shape built from a tool's own `tool_result` (`mutationRoute`).
 *  Only `inner` is read — never the bash output: the `[path#TAG]` header fallback of the
 *  top-level grep tool would let any command's `printf` in the same line certify a file as
 *  read (review r1). Kinds:
 *    read-anchors — grep/ast_grep: record the anchored files (`inner.files`) as read
 *    apply        — the REAL write: `resolve` applying a staged ast_edit
 *                   (`inner.sourceResultDetails.files`), or an ast_edit that applied directly
 *    preview      — staged ast_edit (`inner.applied` not true): backpressure-invalidate only,
 *                   on the files the preview matched (`inner.files`, trusted as-is when it is
 *                   an array) else the paths the call named (`args.paths`)
 *    none         — anything else (a reject, a resolve of another tool, a blocked or failed
 *                   command, a tool that touches no local file) */
export function toolCommandRoute(entry, cwd) {
	if (!entry || typeof entry !== "object" || typeof entry.tool !== "string") return { kind: "none", files: [] };
	const inner = entry.inner && typeof entry.inner === "object" ? entry.inner : null;
	if (entry.tool === "grep" || entry.tool === "ast_grep") {
		return { kind: "read-anchors", files: searchTrackTargets(inner, "", cwd) };
	}
	if (entry.tool === "ast_edit") {
		if (inner && inner.applied === true) return { kind: "apply", files: astEditResultFiles(inner, cwd) };
		if (!inner) return { kind: "none", files: [] };
		return { kind: "preview", files: Array.isArray(inner.files) ? astEditResultFiles(inner, cwd) : astEditCallPaths(entry.args, cwd) };
	}
	if (entry.tool === "resolve" && inner && inner.action === "apply" && inner.sourceToolName === "ast_edit") {
		return { kind: "apply", files: resolvedAstEditFiles(inner, cwd) };
	}
	return { kind: "none", files: [] };
}

/** Routes of the tool commands a bash result records, in invocation order. An `ast_edit`
 *  record is skipped: the ast_edit that ran inside bash fired its own nested `tool_result`
 *  (measured) and `mutationRoute` routes that one — it fires even when the bash line is
 *  backgrounded and this result never carries the record (review r1). `resolve` fires no
 *  event of its own, so its apply is routed from here. [] when nothing is recorded. */
export function toolCommandRoutes(details, cwd) {
	const commands = details && typeof details === "object" ? details.toolCommands : null;
	if (!Array.isArray(commands)) return [];
	const out = [];
	for (const entry of commands) {
		if (entry && typeof entry === "object" && entry.tool === "ast_edit") continue;
		const route = toolCommandRoute(entry, cwd);
		if (route.kind !== "none") out.push(route);
	}
	return out;
}

/** tool_result-side ledger routing for mutating tools. Kinds:
 *    apply        — an `ast_edit` result that applied directly (`details.applied` true), or a
 *                   top-level `resolve` result applying a staged ast_edit (bash inactive)
 *    preview      — a staged `ast_edit` result: backpressure-invalidate only
 *    files        — plain file write/edit targets: for `edit`, the files the RESULT names
 *                   (`editResultFiles` — omp reports what it wrote, resolved) when it names
 *                   any, else the authored input (#158)
 *    none         — a `resolve` result that applied nothing of ast_edit's
 *  An `ast_edit` or `resolve` result is classified exactly like a bash tool-command record
 *  (`toolCommandRoute`), nested in bash or not. */
export function mutationRoute(toolName, input, details, cwd) {
	if (toolName === "ast_edit" || toolName === "resolve") {
		const route = toolCommandRoute({ tool: toolName, args: input, inner: details }, cwd);
		return route.kind === "none" && toolName === "ast_edit" ? { kind: "preview", files: astEditCallPaths(input, cwd) } : route;
	}
	if (toolName === "edit") {
		const reported = editResultFiles(details, cwd);
		if (reported.length) return { kind: "files", files: reported };
	}
	return { kind: "files", files: editTargets(toolName, input, cwd) };
}
