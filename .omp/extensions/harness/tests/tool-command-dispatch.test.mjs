// tool-command-dispatch.test.mjs — bash 도구 명령(ast_edit·resolve·ast_grep)의 게이트·원장 배선 (#160).
//
// omp 19.1.0이 `xd://` 디바이스를 bash 도구 명령으로 바꿨다. 2026-12-14 omp 19.6.0에서 캡처 확장으로
// 실측한 이벤트 형태(docs/handoff/handoff_2026-12-12_omp-19-5-1-friction-audit.md §1 C3·§3 U6의 후속):
//   - bash 안의 `ast_edit`는 중첩 `tool_call`을 따로 낸다 — toolName "ast_edit",
//     toolCallId "<bash id>:cmd:<n>", parentToolCallId = bash 호출 id, input = 파싱된 `{ ops, paths }`.
//     그 핸들러의 `{ block: true }`는 명령을 실제로 막는다(bash 결과 isError, `[exit code 1]`,
//     체인의 `&& resolve`는 실행되지 않음, 중첩 tool_result 없음).
//   - 실행된 `ast_edit`는 중첩 `tool_result`도 낸다(details = `{ …, applied: false, files, fileReplacements }`).
//   - `resolve`·`reject`는 중첩 이벤트가 없다. bash `tool_result.details.toolCommands[]`에만 실린다:
//     `{ tool, mode: "execute", exitCode, args, tier, inner }` — resolve의 inner는
//     `{ action: "apply", reason, sourceToolName: "ast_edit", label, sourceResultDetails: { applied: true, files, … } }`,
//     reject의 inner는 `{ action: "discard", reason }`. 막히거나 실패한 명령의 기록에는 `inner`가 없다.
//   - ast_edit의 기록도 같은 배열에 있다(inner = 중첩 결과의 details).
// 배선: pre-gate는 중첩 tool_call의 input.paths(mutationCallTargets). 사후 원장은 호출마다 소스 하나 —
// ast_edit는 자기 tool_result(중첩이든 top-level이든; bash 줄이 백그라운드여도 온다)로 preview/apply를,
// resolve는 중첩 이벤트가 없으므로 bash 결과의 toolCommands[](toolCommandRoutes — ast_edit 기록은 건너뜀)로
// apply를, bash가 비활성일 때의 top-level resolve는 자기 tool_result로 apply를 흘린다. toolCommands 라우팅은
// 검증 트래커보다 먼저 돈다(`resolve … && node --test`의 FAIL이 무효화에 덮이지 않게).
//
// Run: node --test .omp/extensions/harness/tests/tool-command-dispatch.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	astEditCallPaths,
	mutationCallTargets,
	mutationRoute,
	toolCommandRoute,
	toolCommandRoutes,
} from '../gates/read-path.mjs';
import { loadHarness, ctxFor } from './helpers/harness-handlers.mjs';
import { mkdtempReal } from './helpers/real-tmpdir.mjs';
import { readBackpressure, writeBackpressure } from '../gates/state-origin.mjs';

// An EMPTY temp dir, not a fixed path: localFileTarget consults the disk for symlinks.
const CWD = mkdtempSync(join(tmpdir(), 'toolcmd-cwd-'));
test.after(() => rmSync(CWD, { recursive: true, force: true }));

/** A toolCommands[] record as omp 19.6.0 writes it (measured shape). */
const record = (tool, inner, args = {}) => ({ tool, mode: 'execute', exitCode: inner ? 0 : 1, args, tier: tool === 'ast_edit' ? 'write' : 'read', ...(inner ? { inner } : {}) });
const preview = (files, args) => record('ast_edit', { totalReplacements: 1, filesTouched: files.length, filesSearched: 1, applied: false, limitReached: false, files, fileReplacements: files.map((path) => ({ path, count: 1 })) }, args ?? { ops: [{ pat: 'a', out: 'b' }], paths: files });
const apply = (files) => record('resolve', { action: 'apply', reason: 'r', sourceToolName: 'ast_edit', label: 'AST Edit', sourceResultDetails: { applied: true, files, fileReplacements: files.map((path) => ({ path, count: 1 })) } }, { reason: 'r' });

// ── toolCommandRoute: 기록 하나의 분류

test('route: resolve apply는 sourceResultDetails.files의 apply (실측 형태)', () => {
	assert.deepEqual(toolCommandRoute(apply(['/abs/a.mjs', 'rel/b.mjs']), CWD),
		{ kind: 'apply', files: [resolve('/abs/a.mjs'), resolve(CWD, 'rel/b.mjs')] });
});

test('route: reject(discard)·다른 도구의 resolve·inner 없는 resolve는 none', () => {
	assert.deepEqual(toolCommandRoute(record('reject', { action: 'discard', reason: 'r' }, { reason: 'r' }), CWD), { kind: 'none', files: [] });
	assert.deepEqual(toolCommandRoute(record('resolve', { action: 'apply', reason: 'r', sourceToolName: 'custom_stage', sourceResultDetails: { files: ['x.mjs'] } }), CWD), { kind: 'none', files: [] });
	assert.deepEqual(toolCommandRoute(record('resolve', null, { reason: 'r' }), CWD), { kind: 'none', files: [] });
});

test('route: ast_edit 스테이징(applied:false)은 inner.files의 preview — 빈 배열도 그대로 신뢰', () => {
	assert.deepEqual(toolCommandRoute(preview(['/abs/p.mjs', 'q.mjs']), CWD),
		{ kind: 'preview', files: [resolve('/abs/p.mjs'), resolve(CWD, 'q.mjs')] });
	assert.deepEqual(toolCommandRoute(preview([], { ops: [], paths: ['nothing-matched.mjs'] }), CWD), { kind: 'preview', files: [] });
});

test('route: inner.files가 배열이 아니면 args.paths로 폴백, inner 자체가 없으면(막힘·실패) none', () => {
	const noFiles = record('ast_edit', { applied: false }, { ops: [], paths: ['p.mjs', 'xd://nope'] });
	assert.deepEqual(toolCommandRoute(noFiles, CWD), { kind: 'preview', files: [resolve(CWD, 'p.mjs')] });
	const blocked = record('ast_edit', null, { ops: [], paths: ['p.mjs'] });
	assert.equal('inner' in blocked, false);
	assert.deepEqual(toolCommandRoute(blocked, CWD), { kind: 'none', files: [] });
});

test('route: ast_edit 직접 적용(applied:true)은 inner.files의 apply', () => {
	assert.deepEqual(toolCommandRoute(record('ast_edit', { applied: true, files: ['x.mjs'] }), CWD),
		{ kind: 'apply', files: [resolve(CWD, 'x.mjs')] });
});

test('route: grep/ast_grep 명령은 inner.files만 read-anchors로 — bash 출력의 [path#TAG] 헤더는 읽지 않는다 (r1 high)', () => {
	assert.deepEqual(toolCommandRoute(record('ast_grep', { files: ['/abs/hit.ts', 'src/hit2.ts'] }), CWD),
		{ kind: 'read-anchors', files: [resolve('/abs/hit.ts'), resolve(CWD, 'src/hit2.ts')] });
	// files 없는 inner: 같은 줄의 printf가 찍은 헤더로 읽음을 인증하면 read-before-edit 우회라 빈 목록
	assert.deepEqual(toolCommandRoute(record('ast_grep', { matches: 1 }), CWD), { kind: 'read-anchors', files: [] });
	assert.deepEqual(toolCommandRoute(record('grep', { files: [] }), CWD), { kind: 'read-anchors', files: [] });
	assert.deepEqual(toolCommandRoute(record('grep', null), CWD), { kind: 'read-anchors', files: [] });
});

test('route: 로컬 파일을 만지지 않는 도구·비객체·tool 없는 기록은 none', () => {
	assert.deepEqual(toolCommandRoute(record('lsp', { hover: 'x' }), CWD), { kind: 'none', files: [] });
	assert.deepEqual(toolCommandRoute(record('retain', { ok: true }), CWD), { kind: 'none', files: [] });
	for (const bad of [null, undefined, 'ast_edit', 42, {}, { mode: 'execute' }, { tool: 7 }]) {
		assert.deepEqual(toolCommandRoute(bad, CWD), { kind: 'none', files: [] }, JSON.stringify(bad));
	}
});

test('route: 결과 payload의 URI 항목은 원장에 들어가지 않는다', () => {
	assert.deepEqual(toolCommandRoute(apply(['xd://x', 'local:/plan.md', 'memory://m', 'ok.mjs']), CWD),
		{ kind: 'apply', files: [resolve(CWD, 'ok.mjs')] });
	assert.deepEqual(toolCommandRoute(preview(['xd:/ast_edit', 'ok.mjs']), CWD),
		{ kind: 'preview', files: [resolve(CWD, 'ok.mjs')] });
});

// ── toolCommandRoutes: bash 결과 하나의 기록 전부, 호출 순서대로

test('routes: `ast_edit … && resolve …` 한 줄은 apply만 — ast_edit 기록은 건너뛰고(중첩 tool_result가 소유) none은 빠진다', () => {
	const details = { wallTimeMs: 3, toolCommands: [preview(['/abs/a.mjs']), apply(['/abs/a.mjs']), record('reject', { action: 'discard', reason: 'r' })] };
	assert.deepEqual(toolCommandRoutes(details, CWD), [{ kind: 'apply', files: [resolve('/abs/a.mjs')] }]);
	assert.deepEqual(toolCommandRoutes({ toolCommands: [record('ast_edit', { applied: true, files: ['x.mjs'] })] }, CWD), []);
	assert.deepEqual(toolCommandRoutes({ toolCommands: [record('ast_grep', { files: ['h.ts'] }), apply(['a.mjs'])] }, CWD), [
		{ kind: 'read-anchors', files: [resolve(CWD, 'h.ts')] },
		{ kind: 'apply', files: [resolve(CWD, 'a.mjs')] },
	]);
});

test('routes: toolCommands 부재·비배열·비객체 항목은 빈 목록 또는 건너뜀', () => {
	assert.deepEqual(toolCommandRoutes(undefined, CWD), []);
	assert.deepEqual(toolCommandRoutes({ exitCode: 1 }, CWD), []);
	assert.deepEqual(toolCommandRoutes({ toolCommands: 'ast_edit' }, CWD), []);
	assert.deepEqual(toolCommandRoutes({ toolCommands: [null, 'x', apply(['a.mjs'])] }, CWD), [{ kind: 'apply', files: [resolve(CWD, 'a.mjs')] }]);
});

// ── tool_call 측: ast_edit의 input.paths가 pre-edit 게이트 대상

test('mutationCallTargets: ast_edit의 paths를 게이트 대상으로 — URI 제외, 글롭·디렉터리는 그대로', () => {
	assert.deepEqual(mutationCallTargets('ast_edit', { ops: [], paths: ['src/x.ts', 'xd://nope', 'src/**/*.ts', 'src'] }, CWD),
		[resolve(CWD, 'src/x.ts'), resolve(CWD, 'src/**/*.ts'), resolve(CWD, 'src')]);
	assert.deepEqual(astEditCallPaths({ paths: ['/abs/y.ts'] }, CWD), [resolve('/abs/y.ts')]);
});

test('astEditCallPaths: 한 항목의 목록을 omp처럼 나눈다 — `,`·`;`·공백, 따옴표·앞뒤 공백 제거 (r2 high, 19.6.0 실측)', (t) => {
	const root = mkdtempReal('toolcmd-split-');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, 'src'));
	for (const f of ['a.ts', 'b.ts', 'my file.ts']) writeFileSync(join(root, 'src', f), '');
	const a = join(root, 'src', 'a.ts'), b = join(root, 'src', 'b.ts');
	const targets = (entry) => astEditCallPaths({ paths: [entry] }, root);
	// measured separators: each rewrote BOTH files
	assert.deepEqual(targets(`${a},${b}`), [a, b]);
	assert.deepEqual(targets(`${a};${b}`), [a, b]);
	assert.deepEqual(targets(`${a} ${b}`), [a, b]);
	assert.deepEqual(targets('src/a.ts, src/b.ts'), [a, b]);
	assert.deepEqual(targets(` ${a}`), [a], 'leading whitespace is trimmed (measured)');
	assert.deepEqual(targets(`"${a}"`), [a], 'one pair of surrounding quotes comes off');
	// an entry that exists on disk as written is one path, whitespace and all
	assert.deepEqual(targets('src/my file.ts'), [join(root, 'src', 'my file.ts')]);
	// `;` needs no part to exist; `,` needs some; whitespace needs all
	assert.deepEqual(targets('src/nope1.ts;src/nope2.ts'), [join(root, 'src', 'nope1.ts'), join(root, 'src', 'nope2.ts')]);
	assert.deepEqual(targets('src/nope1.ts,src/b.ts'), [join(root, 'src', 'nope1.ts'), b]);
	assert.deepEqual(targets('src/nope1.ts,src/nope2.ts'), [join(root, 'src/nope1.ts,src/nope2.ts')], 'no part exists: omp keeps the comma entry whole');
	assert.deepEqual(targets('src/a.ts src/nope.ts'), [join(root, 'src/a.ts src/nope.ts')], 'whitespace split needs every part');
	// escapes and braces are not separators; a glob part without a slash stops the whitespace split
	assert.deepEqual(targets('src/a\\ b.ts'), [join(root, 'src/a\\ b.ts')]);
	assert.deepEqual(targets('src/{a,b}.ts'), [join(root, 'src/{a,b}.ts')]);
	assert.deepEqual(targets('src/a.ts x*.ts'), [join(root, 'src/a.ts x*.ts')]);
	assert.deepEqual(targets('src/a.ts src/*.ts'), [a, join(root, 'src/*.ts')], 'a glob part with a slash splits when its base exists');
	// URL parts never enter the gate targets; a non-string entry is skipped
	assert.deepEqual(targets(`${a};xd://nope`), [a]);
	assert.deepEqual(astEditCallPaths({ paths: [42, null, `${a}`] }, root), [a]);
});

test('astEditCallPaths: 각 부분의 머리를 omp처럼 펼친다 — `@/abs`, `~/`, 유니코드 공백 (r3 C4)', (t) => {
	const root = mkdtempReal('toolcmd-expand-');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const abs = join(root, 'x.ts');
	writeFileSync(abs, '');
	const targets = (entry) => astEditCallPaths({ paths: [entry] }, root);
	assert.deepEqual(targets(`@${abs}`), [abs], '@ before an absolute path is a mention marker, not a directory');
	assert.deepEqual(targets('~/x.ts'), [join(homedir(), 'x.ts')]);
	assert.deepEqual(targets('src/a\u00A0b.ts'), [join(root, 'src/a b.ts')], 'a Unicode space becomes a plain space');
	assert.deepEqual(targets(`${abs},@${abs}`), [abs, abs], 'parts of a list are expanded too');
	assert.deepEqual(targets('@local://plan.md'), [], 'a URL once the marker is off names no file');
});

test('mutationCallTargets: paths가 없거나 배열이 아니면 빈 목록, edit/write는 editTargets 위임', () => {
	assert.deepEqual(mutationCallTargets('ast_edit', { ops: [] }, CWD), []);
	assert.deepEqual(mutationCallTargets('ast_edit', { paths: 'src/x.ts' }, CWD), []);
	assert.deepEqual(mutationCallTargets('ast_edit', undefined, CWD), []);
	assert.deepEqual(mutationCallTargets('write', { path: 'src/a.ts', content: 'x' }, CWD), [resolve(CWD, 'src/a.ts')]);
	assert.deepEqual(mutationCallTargets('edit', { path: 'src/b.ts' }, CWD), [resolve(CWD, 'src/b.ts')]);
});

// ── tool_result 측: top-level ast_edit 결과는 bash 기록과 같은 분류

test('mutationRoute: ast_edit 결과 — 스테이징은 preview, 직접 적용은 apply, details 없으면 입력 paths의 preview; resolve 결과는 apply 또는 none', () => {
	const input = { ops: [], paths: ['p.mjs'] };
	assert.deepEqual(mutationRoute('ast_edit', input, { applied: false, files: ['p.mjs'] }, CWD), { kind: 'preview', files: [resolve(CWD, 'p.mjs')] });
	assert.deepEqual(mutationRoute('ast_edit', input, { applied: true, files: ['p.mjs'] }, CWD), { kind: 'apply', files: [resolve(CWD, 'p.mjs')] });
	assert.deepEqual(mutationRoute('ast_edit', input, undefined, CWD), { kind: 'preview', files: [resolve(CWD, 'p.mjs')] });
	// top-level resolve (bash 비활성): details가 곧 bash 기록의 inner
	assert.deepEqual(mutationRoute('resolve', { reason: 'r' }, apply(['p.mjs']).inner, CWD), { kind: 'apply', files: [resolve(CWD, 'p.mjs')] });
	assert.deepEqual(mutationRoute('resolve', { reason: 'r' }, { action: 'discard', reason: 'r' }, CWD), { kind: 'none', files: [] });
	assert.deepEqual(mutationRoute('resolve', { reason: 'r' }, undefined, CWD), { kind: 'none', files: [] });
	// 일반 write/edit는 그대로 files
	assert.deepEqual(mutationRoute('write', { path: 'src/a.ts' }, { some: 'detail' }, CWD), { kind: 'files', files: [resolve(CWD, 'src/a.ts')] });
});

// ── 배선 (실핸들러): 게이트가 실제로 막고, 원장이 실제로 남는다

const { handlers } = await loadHarness();
const call = handlers.tool_call[0];
const result = handlers.tool_result[0];
const GATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'gates');

/** A git repo session root (repoToplevel resolves the backpressure target) holding `files`. */
function session(t, files) {
	const root = mkdtempReal('toolcmd-');
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
	const r = spawnSync('git', ['init', '-q'], { cwd: root, env, encoding: 'utf8' });
	assert.equal(r.status, 0, r.stderr);
	for (const f of files) {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), 'console.log("x")\n');
	}
	return root;
}
const stateFile = (root, name) => join(root, '.omp', 'harness-state', name);
const readLog = (root) => {
	const p = stateFile(root, 'read-log.txt');
	return existsSync(p) ? [...new Set(readFileSync(p, 'utf8').split('\n').filter((l) => l && !l.startsWith('#origin ')))] : [];
};
const breadcrumbs = (root) => {
	const p = stateFile(root, 'session-log.jsonl');
	return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};
const BASH_ID = 'toolu_01ABC';
/** The nested tool_call omp emits for `ast_edit --ops … --paths …` inside bash (measured). */
const nestedCall = (root, paths) => call({ toolName: 'ast_edit', toolCallId: `${BASH_ID}:cmd:0`, parentToolCallId: BASH_ID, input: { ops: [{ pat: 'a', out: 'b' }], paths } }, ctxFor(root));
/** The bash tool_result carrying `toolCommands` (measured shape; `isError` as the shell reported). */
const bashResult = (root, command, toolCommands, isError = false) =>
	result({ toolName: 'bash', toolCallId: BASH_ID, input: { command }, isError, content: [{ type: 'text', text: isError ? 'x\n[exit code 1]' : '-2│console.log("x")\n+2│console.info("x")' }], details: { wallTimeMs: 3, toolCommands } }, ctxFor(root));

test('wiring: 중첩 ast_edit tool_call — 읽지 않은 기존 파일은 BLOCK, read 뒤·새 파일은 통과', async (t) => {
	const root = session(t, ['src/a.ts']);
	const target = join(root, 'src', 'a.ts');
	const blocked = await nestedCall(root, ['src/a.ts']);
	assert.equal(blocked?.block, true, JSON.stringify(blocked));
	assert.match(blocked.reason, /HARNESS BLOCK: You must read/);
	// 새 파일(존재하지 않음)은 허용 — 기존 top-level ast_edit·edit/write와 같은 의미
	assert.equal(await nestedCall(root, ['src/new.ts']), undefined);
	// read 뒤 통과 — read 결과(details.meta.source)가 원장에 남는 실제 경로로
	await result({ toolName: 'read', input: { path: 'src/a.ts' }, isError: false, details: { meta: { source: { type: 'path', value: target } } }, content: [{ type: 'text', text: '1:x' }] }, ctxFor(root));
	assert.equal(await nestedCall(root, ['src/a.ts']), undefined);
	// top-level(bash 비활성, parentToolCallId 없음)도 같은 게이트
	const top = await call({ toolName: 'ast_edit', toolCallId: 'toolu_02', input: { ops: [], paths: ['src/b.ts'] } }, ctxFor(session(t, ['src/b.ts'])));
	assert.equal(top?.block, true);
});

/** The nested tool_result omp emits for an ast_edit that ran inside bash (measured). */
const nestedAstEditResult = (root, details) =>
	result({ toolName: 'ast_edit', toolCallId: `${BASH_ID}:cmd:0`, parentToolCallId: BASH_ID, input: { ops: [], paths: details.files.map((f) => f.replace(`${root}/`, '')) }, isError: false, content: [], details }, ctxFor(root));
const staged = (files) => ({ totalReplacements: 1, filesTouched: files.length, filesSearched: 1, applied: false, limitReached: false, files, fileReplacements: files.map((path) => ({ path, count: 1 })) });

test('wiring: 중첩 ast_edit tool_result(스테이징)는 backpressure만 UNKNOWN — 원장·breadcrumb은 적용까지 미루고, bash 기록의 ast_edit는 두 번 무효화하지 않는다', async (t) => {
	const root = session(t, ['src/a.ts']);
	const target = join(root, 'src', 'a.ts');
	writeBackpressure(root, 'PASS');
	await nestedAstEditResult(root, staged([target]));
	assert.equal(readBackpressure(root).status, 'UNKNOWN');
	assert.deepEqual(readLog(root), []);
	assert.deepEqual(breadcrumbs(root), []);
	// the bash record of the same ast_edit is skipped: a PASS recorded after the nested result stands
	writeBackpressure(root, 'PASS');
	await bashResult(root, `ast_edit --ops '{"pat":"a","out":"b"}' --paths src/a.ts`, [preview([target])]);
	assert.equal(readBackpressure(root).status, 'PASS');
	assert.deepEqual(readLog(root), []);
});

test('wiring: resolve 적용은 write 원장·breadcrumb·backpressure 전부 — 체인 한 줄과 별도 호출 모두', async (t) => {
	for (const chained of [true, false]) {
		const root = session(t, ['src/a.ts']);
		const target = join(root, 'src', 'a.ts');
		writeBackpressure(root, 'PASS');
		await nestedAstEditResult(root, staged([target]));
		if (chained) {
			await bashResult(root, `ast_edit --ops '{"pat":"a","out":"b"}' --paths src/a.ts && resolve "why"`, [preview([target]), apply([target])]);
		} else {
			await bashResult(root, `ast_edit --ops '{"pat":"a","out":"b"}' --paths src/a.ts`, [preview([target])]);
			await bashResult(root, 'resolve "why"', [apply([target])]);
		}
		assert.equal(readBackpressure(root).status, 'UNKNOWN', `chained=${chained}`);
		assert.ok(readLog(root).includes(target), `chained=${chained}: write ledger ${JSON.stringify(readLog(root))}`);
		assert.deepEqual(breadcrumbs(root).map((e) => [e.kind, e.file]), [['edit', 'src/a.ts']], `chained=${chained}`);
		// the apply marks the file as read for context-gate (a file written this session)
		assert.equal(await nestedCall(root, ['src/a.ts']), undefined, `chained=${chained}: gate after apply`);
	}
});

test('wiring: 적용과 검증이 한 줄에 있으면 FAIL만 남고 PASS는 기록되지 않는다 — 두 순서 모두 (r1·r2 high)', async (t) => {
	const root = session(t, ['src/a.ts']);
	const target = join(root, 'src', 'a.ts');
	const line = (command, pass) =>
		result({ toolName: 'bash', toolCallId: BASH_ID, input: { command, env: { CDPATH: '' } }, isError: false, content: [{ type: 'text', text: pass ? 'ok' : 'not ok\n[exit code 1]' }], details: { ...(pass ? {} : { exitCode: 1 }), toolCommands: [apply([target])] } }, ctxFor(root));
	// `resolve && node --test` failing: FAIL lands on top of the apply's invalidation (r1)
	writeBackpressure(root, 'PASS');
	await line('resolve "why" && node --test', false);
	assert.equal(readBackpressure(root).status, 'FAIL');
	assert.ok(readLog(root).includes(target), 'the apply is still tracked');
	// `node --test && resolve` passing: the test never saw the write — no PASS (r2)
	writeBackpressure(root, 'PASS');
	await line('node --test && resolve "why"', true);
	assert.equal(readBackpressure(root).status, 'UNKNOWN');
	// `resolve && node --test` passing: this result cannot tell the two orders apart — no PASS either
	writeBackpressure(root, 'PASS');
	await line('resolve "why" && node --test', true);
	assert.equal(readBackpressure(root).status, 'UNKNOWN');
	// a verification line that applied nothing (a reject, a blocked ast_edit) still records PASS
	await result({ toolName: 'bash', toolCallId: BASH_ID, input: { command: 'reject "no" && node --test', env: { CDPATH: '' } }, isError: false, content: [{ type: 'text', text: 'ok' }], details: { toolCommands: [record('reject', { action: 'discard', reason: 'no' }, { reason: 'no' })] } }, ctxFor(root));
	assert.equal(readBackpressure(root).status, 'PASS');
});

test('wiring: 적용이 실린 bash 결과는 셸이 실패로 끝나도(`… && false`) 기록되고, 막힌 기록(inner 없음)은 아무것도 남기지 않는다', async (t) => {
	const root = session(t, ['src/a.ts']);
	const target = join(root, 'src', 'a.ts');
	writeBackpressure(root, 'PASS');
	await bashResult(root, `ast_edit … --paths src/a.ts`, [record('ast_edit', null, { ops: [], paths: ['src/a.ts'] })], true);
	assert.deepEqual(readLog(root), []);
	assert.deepEqual(breadcrumbs(root).filter((e) => e.kind === 'edit'), []);
	writeBackpressure(root, 'PASS');
	await bashResult(root, 'resolve "why" && false', [apply([target])], true);
	assert.ok(readLog(root).includes(target), JSON.stringify(readLog(root)));
	assert.deepEqual(breadcrumbs(root).filter((e) => e.kind === 'edit').map((e) => e.file), ['src/a.ts']);
});

test('wiring: 중첩 ast_edit tool_result의 직접 적용(applied:true)과 top-level ast_edit·resolve 결과는 그 자체로 추적한다', async (t) => {
	const root = session(t, ['src/a.ts']);
	const target = join(root, 'src', 'a.ts');
	writeBackpressure(root, 'PASS');
	const details = { ...staged([target]), applied: true };
	await nestedAstEditResult(root, details);
	assert.equal(readBackpressure(root).status, 'UNKNOWN');
	assert.ok(readLog(root).includes(target));
	assert.deepEqual(breadcrumbs(root).map((e) => [e.kind, e.file]), [['edit', 'src/a.ts']]);
	// top-level ast_edit (bash inactive): same route
	const top = session(t, ['src/b.ts']);
	const topTarget = join(top, 'src', 'b.ts');
	writeBackpressure(top, 'PASS');
	await result({ toolName: 'ast_edit', toolCallId: 'toolu_02', input: { ops: [], paths: ['src/b.ts'] }, isError: false, content: [], details: { ...staged([topTarget]), applied: true } }, ctxFor(top));
	assert.equal(readBackpressure(top).status, 'UNKNOWN');
	assert.ok(readLog(top).includes(topTarget));
	// an errored top-level resolve that still reports written files (a stale preview applied in
	// part) is tracked from those files (r3 C5); a plain failure without an apply record is not
	const errored = session(t, ['src/e.ts', 'src/f.ts']);
	const eTarget = join(errored, 'src', 'e.ts');
	await result({ toolName: 'resolve', toolCallId: 'toolu_05', input: { reason: 'r' }, isError: true, content: [{ type: 'text', text: 'partial' }], details: apply([eTarget]).inner }, ctxFor(errored));
	assert.ok(readLog(errored).includes(eTarget), JSON.stringify(readLog(errored)));
	await result({ toolName: 'resolve', toolCallId: 'toolu_06', input: { reason: 'r' }, isError: true, content: [{ type: 'text', text: 'Nothing to resolve' }], details: undefined }, ctxFor(errored));
	assert.equal(readLog(errored).includes(join(errored, 'src', 'f.ts')), false);
	// top-level resolve (bash inactive): the REAL apply of a top-level staged ast_edit (r1 medium)
	const res = session(t, ['src/c.ts']);
	const resTarget = join(res, 'src', 'c.ts');
	writeBackpressure(res, 'PASS');
	await result({ toolName: 'ast_edit', toolCallId: 'toolu_03', input: { ops: [], paths: ['src/c.ts'] }, isError: false, content: [], details: staged([resTarget]) }, ctxFor(res));
	assert.deepEqual(readLog(res), [], 'a top-level preview invalidates only');
	await result({ toolName: 'resolve', toolCallId: 'toolu_04', input: { reason: 'r' }, isError: false, content: [], details: apply([resTarget]).inner }, ctxFor(res));
	assert.ok(readLog(res).includes(resTarget), JSON.stringify(readLog(res)));
	assert.deepEqual(breadcrumbs(res).map((e) => [e.kind, e.file]), [['edit', 'src/c.ts']]);
	// a nested resolve result (none measured) defers to the bash record
	await result({ toolName: 'resolve', toolCallId: `${BASH_ID}:cmd:1`, parentToolCallId: BASH_ID, input: { reason: 'r' }, isError: false, content: [], details: apply([join(res, 'src', 'd.ts')]).inner }, ctxFor(res));
	assert.equal(readLog(res).includes(join(res, 'src', 'd.ts')), false);
});

test('wiring: bash 안 ast_grep 기록의 files는 read 앵커로 남아 앵커된 파일의 ast_edit가 통과한다', async (t) => {
	const root = session(t, ['src/a.ts', 'src/other.ts']);
	const target = join(root, 'src', 'a.ts');
	await bashResult(root, `ast_grep --pattern 'console.log($$$A)' --paths src`, [record('ast_grep', { files: [target] })]);
	assert.deepEqual(readLog(root), [target]);
	assert.equal(await nestedCall(root, ['src/a.ts']), undefined);
	const other = await nestedCall(root, ['src/other.ts']);
	assert.equal(other?.block, true, 'files the search did not certify stay gated');
});

test('wiring: 중첩 tool_call이 막힌 다음 bash 결과(inner 없는 기록, isError)는 backpressure 기록 외에 아무것도 남기지 않는다', async (t) => {
	const root = session(t, ['src/a.ts']);
	const blocked = await nestedCall(root, ['src/a.ts']);
	assert.equal(blocked?.block, true);
	await bashResult(root, `ast_edit … --paths src/a.ts && resolve "x"`, [record('ast_edit', null, { ops: [], paths: ['src/a.ts'] })], true);
	assert.deepEqual(readLog(root), []);
	assert.deepEqual(breadcrumbs(root).filter((e) => e.kind === 'edit'), []);
});

// ── 게이트 통합: ast_edit 대상이 context-gate의 read-before-edit를 그대로 받는다

const runGate = (script, payload) =>
	spawnSync('node', [join(GATES, script)], { input: JSON.stringify(payload), encoding: 'utf-8' });

test('context-gate 통합: ast_edit paths 대상 미read → BLOCK, read 후 → 통과', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'toolcmd-gate-'));
	try {
		writeFileSync(join(tmp, 't.mjs'), 'console.log("x")\n');
		const targets = mutationCallTargets('ast_edit', { ops: [], paths: ['t.mjs'] }, tmp);
		assert.equal(targets.length, 1);
		const payload = (fp) => ({ tool_name: 'Edit', tool_input: { file_path: fp }, session_state: { cwd: tmp } });
		const blocked = runGate('context-gate.mjs', payload(targets[0]));
		assert.equal(blocked.status, 2, `expected BLOCK, got ${blocked.status}: ${blocked.stderr}`);
		const tracked = runGate('read-tracker.mjs', { tool_name: 'Read', tool_input: { file_path: targets[0] }, session_state: { cwd: tmp } });
		assert.equal(tracked.status, 0);
		const allowed = runGate('context-gate.mjs', payload(targets[0]));
		assert.equal(allowed.status, 0, `expected allow, got ${allowed.status}: ${allowed.stderr}`);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
