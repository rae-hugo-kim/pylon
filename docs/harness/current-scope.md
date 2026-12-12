# Current Scope: sloppy-edit-gate-158

**Created**: 2026-12-12
**Seed**: docs/harness/seed.yaml (task_id 20261212-094800-158a, v1)
**Issue**: #158

## MUST
- `editTargets`가 sloppy 페이로드의 `@@:open <path>` 헤더를 omp `editInputPaths`(v19.5.1)와 같은 규칙으로 읽고(한 호출의 여러 헤더 포함), 기존 `editTarget`의 pi-edit 규칙으로 해석합니다.
- `tool_result`에서 결과가 이름 짓는 파일(`details.path`·`details.perFileResults[].path`)을 입력 파싱보다 우선합니다.
- `.omp/config.yml`에 `edit.mode: hashline`을 둡니다(임시 완화, 사용자 결정 2026-12-12).
- AC1·AC3는 `omp -p` 새 세션으로 재고 어떤 세션·모드로 쟀는지 PR에 적습니다.

## MUST NOT
- hashline 파싱·`write` 라우팅을 바꾸지 않고, 이전에 차단되던 형태를 통과시키지 않습니다.
- bash 도구 명령(`ast_edit`·`resolve`) 경로(#160)와 URL 스킴 allowlist(#150)를 건드리지 않습니다.
- 임시 완화를 떼지 않습니다 — 결정 게이트에서 묻습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/config.yml`에 `edit.mode: hashline`이 있고(`omp config get edit.mode` → `hashline`), 새 세션(`omp -p --no-session --no-skills --no-rules`, 리포 설정 그대로)에서 한 번도 읽지 않은 `artifacts/probe-158/fresh-ac1.ts`에 보낸 hashline `edit`이 `HARNESS BLOCK: You must read '…/fresh-ac1.ts' before editing it.`로 막히고 파일이 그대로입니다(2026-12-12, omp 19.5.1)
- [x] AC2 — `mutationCallTargets('edit', { input: '@@:open src/a.ts\n…\n@@:open src/b.ts\n…' }, CWD)` → `[<CWD>/src/a.ts, <CWD>/src/b.ts]` (`read-path.test.mjs` "#158 AC2: every `@@:open <path>` header of a sloppy payload is an edit target" — 단일·다중·Rust 공백 선행 빈 줄(NBSP·U+0085·U+3000·VT·FF·U+2028·CR, 2,000줄 선형 시간 상한)·경로 공백(Rust 집합: U+0085·NBSP·U+FEFF)·CRLF·절대·URL 스킴·`file://`·래퍼·`~`·JSON 인용·`all`·`@@:end`·이스케이프·U+2028·형식 분기·hashline 헤더 상시 읽기 포함; "#158 r1: the `*** Update File:` headers of an update patch are edit targets" — sloppy 도구가 적용하는 두 번째 형식). 리더는 omp 네이티브 검사기 `editInspect`와 대조하는 `edit-input-oracle.test.mjs`(102개 입력 × 두 모드 = 204 run; 적용되는 run마다 검사기 경로 ⊆ 게이트 경로, 검사기 오류·`editInspect` 부재는 실패, 적용 run 하한 40)로 고정
- [x] AC3 — 새 세션(`omp -p … --config <edit.mode: sloppy 오버레이>`)에서 읽지 않은 `fresh-ac3.ts`의 `@@:open` 편집이 `HARNESS BLOCK: You must read '…/fresh-ac3.ts' before editing it.`로 막히고, `read` 뒤 같은 편집은 적용되며 `session-log.jsonl`에 `{"kind":"edit","file":"artifacts/probe-158/target.ts"}`가 남고 `backpressure-status`가 `PASS` → `UNKNOWN`이 됩니다. 여러 파일 호출(`m1` 읽음·`m2` 안 읽음)은 차단, 둘 다 읽은 뒤 적용되고 두 파일 모두 `kind: "edit"`로 기록됩니다. 리뷰 뒤 추가 실측(같은 방식): r1 — `*** Begin Patch`+`*** Update File:` 봉투(단일·2섹션)가 읽지 않은 파일에 `HARNESS BLOCK`(r1 전에는 차단 없이 적용됐음), hashline `MV`는 원본·대상 두 파일이 `kind: "edit"`; r2 — NBSP 빈 줄 뒤 `@@:open`이 `HARNESS BLOCK`(2026-12-12, omp 19.5.1). 단위: `read-path.test.mjs` "#158 AC3: mutationRoute routes an edit to the files its result names, else the authored input"(`sourcePath`·per-file `isError` 포함)
- [x] AC4 — `node --test .omp/extensions/harness/tests/read-path.test.mjs` 54/54 통과(2026-12-12, 리뷰 r4 PASS WITH NOTES 뒤 후속 수정 — 헤더 한 줄 trim 선형화·스프레드 push 제거·타이밍 행 — 반영 뒤 재실행); `read-path.mjs`를 import하는 테스트 6파일 + `edit-input-oracle.test.mjs` = 7파일 102/102 통과(verifier 재실행: 하네스 전체 919/919); `node scripts/docs-drift` 0 errors(closeout 대기 경고 1건은 커밋 순서상 예상)
