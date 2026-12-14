# Current Scope: tool-command-dispatch-160

**Created**: 2026-12-14
**Seed**: docs/harness/seed.yaml (task_id 20261214-094310-7c2a, v1)
**Issue**: #160

## MUST
- 범위 1을 먼저 실측합니다: 캡처 확장을 실은 새 `omp -p --no-session` 세션에서 bash 안 `ast_edit`·`resolve`·`reject`가 확장에 어떤 `tool_call`·`tool_result`로 오는지(`parentToolCallId`, `input`, `details.toolCommands[]`) 기록하고, 중첩 `tool_call`의 `{ block: true }`가 실제로 명령을 막는지 확인합니다.
- pre-gate: `ast_edit`의 `input.paths`에 cross-repo 가드 ①과 context-gate를 `edit`/`write`처럼 적용합니다(명령 문자열 파싱 없음).
- 사후 추적: bash 결과의 `details.toolCommands[]`에서 `resolve`의 ast_edit 적용 파일을 기존 apply 경로(write-tracker·backpressure-invalidator·breadcrumb·mermaid-check)로, 스테이징은 invalidator만, grep/ast_grep 기록은 read 앵커로 흘립니다.
- 도달하지 않는 `xdev` 경로(`xdevEnvelope`·`deviceArgPaths`·`AST_EDIT_DEVICE`·`mutationRoute` xdev 분기)와 `tests/xdev-dispatch.test.mjs`를 없애고, 계약 문서(`:70`·`:72`, §1, Known residual surfaces)를 코드와 맞춥니다.
- 게이트 동작은 이 워크트리에서 띄운 새 세션으로 실측하고 세션·모드를 PR에 적습니다.

## MUST NOT
- sloppy `edit` 입력 파싱(#158)·임의 bash 명령의 파일 쓰기 추적·#21 자체·`INTERNAL_SCHEMES`(#150)·`harness-surface.md`(#162)는 고치지 않습니다.
- `.omp/config.yml`을 바꾸지 않습니다. 버전 범프·태그·머지·force-push를 하지 않습니다.
- 계약 문서·CHANGELOG·audit에서 이 이슈 밖의 줄을 고치지 않습니다.

## Acceptance Criteria
- [x] AC1 — 실측 결과(2026-12-14, omp 19.6.0, `omp -p --no-session --model anthropic/claude-fable-5-1 --thinking low -e <캡처 확장>` ×2 + 고친 확장을 로드한 같은 모드의 세션 ×4)를 PR 본문 "범위 1 실측"에 적습니다. 요지: bash 안 `ast_edit`는 중첩 `tool_call`(toolName `ast_edit`, toolCallId `<bash id>:cmd:0`, `parentToolCallId`, input `{ ops, paths }`)과 중첩 `tool_result`(details `{ …, applied:false, files, fileReplacements, displayContent }`)를 따로 냅니다. 중첩 `tool_call`의 `{ block:true }`는 bash 결과를 `isError:true`·`[exit code 1]`로 만들고 `toolCommands[0]`은 `inner` 없이 `exitCode:1`, 체인의 `&& resolve`는 실행되지 않으며 파일은 그대로입니다. `resolve`·`reject`는 중첩 이벤트 없이 `toolCommands[]`에만 실립니다(`inner.action` `apply`/`discard`, `sourceResultDetails.files`). `ast_grep`은 `command not found`(`astGrep.enabled: false`).
- [x] AC2 — `tests/tool-command-dispatch.test.mjs` 24건: 순수 분류기(`toolCommandRoute`/`toolCommandRoutes`/`mutationCallTargets('ast_edit')`/`astEditCallPaths` 목록 분할·머리 확장/`mutationRoute('ast_edit'|'resolve')`), 실핸들러 배선(중첩 ast_edit 결과의 preview·apply, resolve 체인 한 줄·별도 호출·`… && false`, 적용+검증 한 줄의 두 순서, top-level ast_edit·resolve, 오류 반환 resolve, ast_grep 앵커, 막힌 기록), context-gate 통합. HEAD 코드에 같은 테스트를 돌리면 `astEditCallPaths` export 부재로 로드 실패, 행동 RED 프로브는 중첩 `ast_edit` `tool_call` → `undefined`(차단 없음), resolve apply 뒤 `read-log.txt` 부재. 새 세션 실측: 읽은 뒤의 `ast_edit … && resolve …`가 파일을 바꾸고 `session-log.jsonl`에 `{"kind":"edit","file":"…/probe.ts"}`가 남으며, 글롭 적용은 읽지 않은 `other.ts`를 `read-log.txt`에 기록하고 대상 리포(`/tmp/probe-160/repo`)의 backpressure를 `PASS → UNKNOWN`으로, `… && resolve … && node --test <없는 파일>`은 `FAIL`로 만듭니다. `tests/backpressure-roots.test.mjs` "tool-command preview/apply invalidate B without resetting A"도 통과합니다.
- [x] AC3 — 새 세션 실측: 읽지 않은 `/tmp/probe-160/target/probe.ts`에 `ast_edit … && resolve "smoke apply"` 한 줄 → 모델이 받은 오류 `HARNESS BLOCK: You must read '/tmp/probe-160/target/probe.ts' before editing it.`, `hook-debug.log`에 `context-gate: File not in read log, blocking`, 파일 불변. 목록 항목(`--paths "one.ts,two.ts"`, 리뷰 r2)과 따옴표로 감싼 `"~/probe-160-home.ts"`(리뷰 r3)도 같은 `HARNESS BLOCK`으로 막히고 읽은 뒤에는 omp가 같은 파일을 고칩니다. 막을 수 없는 형태는 계약 문서 Known residual surfaces "`ast_edit` targets the gate cannot judge (#160)"에 적었습니다: 글롭 `--paths`(`File does not exist (new file), allowing`으로 허용 → 적용은 추적), 디렉터리 대상(디렉터리 자체가 읽혀야 통과), `cd` 뒤 상대 `--paths`(omp가 exit 2로 거부, 중첩 이벤트 없음).
- [x] AC4 — `xdevEnvelope`·`deviceArgPaths`·`AST_EDIT_DEVICE`·`mutationRoute` xdev 분기·`tests/xdev-dispatch.test.mjs` 삭제(구버전 호환 유지 사유 없음 — `write` 결과의 `details.xdev`는 19.x에 존재하지 않음). 계약 문서 `:70`(`read-path` 헬퍼 서술)·`:72`(`backpressure-invalidator`)·§1 "Bash tool commands (#160)"·Known residual surfaces가 코드와 일치합니다. `node --test .omp/extensions/harness/tests/*.test.mjs` → 925 pass / 0 fail(2026-12-14, 마지막 편집 뒤), `node scripts/docs-drift` → 0 errors(closeout 전 "Closeout pending" 경고 1건만). 리뷰 3-pass: r1 PASS WITH NOTES(high 2·medium 2) → 반영 → r2 FAIL(high 2) → 반영 → r3 PASS WITH NOTES(medium 2 → 후속 커밋 a92c27c에서 반영), 사이드카 `docs/reviews/review-2026-12-14-193020.json`(이종성 CONFIRMED: fable-5-1 / gpt-6-astra / opus-5-5).
