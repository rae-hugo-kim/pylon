# Current Scope: omp-19x-measurements-163

**Created**: 2026-12-18
**Seed**: docs/harness/seed.yaml (task_id 20261218-103725-b4b7, v1)
**Issue**: #163

## MUST
- U1~U5를 omp 19.7.1에서 `/tmp`의 임시 리포로 실측하고, 절차와 관측을 통합 계약 문서 Known residual surfaces에 날짜·버전과 함께 적습니다.
- 다섯 항목을 "문제 없음 / 잔존면 / 충돌(이슈 번호)" 중 하나로 분류합니다.
- 실측으로 재현된 충돌은 고치지 않고 결정 요청 이슈로 냅니다(항목당 1건, 합계 최대 5건, `gh-loop-issue.mjs decide --kind decision`).
- 재지 못한 것은 추정으로 채우지 않고 "Not measured"와 이유로 적습니다.

## MUST NOT
- 게이트 코드와 확인된 충돌을 고치지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`)을 실측으로 바꾸지 않습니다.
- #171(`event.input.env` 리더)과 겹치는 이슈를 만들지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/rules/harness-harness_integration_contract.md` Known residual surfaces의 `omp 19.x measurements U1–U5 (#163)` 항목이 U1~U5 각각의 절차(픽스처, 중첩 `omp -p --no-session` + 캡처 확장, 호출한 명령)와 관측을 적습니다. U1: verifier 스폰 2회 — `npm test`·`npm run build` 전체 실행, 60초 창 이관(`details.async: { state: "running", jobId: "echo-1" }`) 뒤 `wait`로 결과를 받고 `PASS`. U2: 한 메시지의 검증 + `git commit` 3회와 대조 1회(`HARNESS WARNING: No build/test verification recorded.` 뒤 착지, `Status is PASS, allowing` 뒤 착지, 대조는 `HARNESS BLOCK: Last verification failed`), `read` + `write` 1회(`HARNESS BLOCK: You must read … before editing it.`). U3: 남은 `rev` 키는 `details.meta.source.type: "path"`(작업 트리 내용), `git://show/HEAD~1:probe-a.md`는 `type: "internal"`·read-log 무기록·`write` 차단. U4: `.envrc`의 `GIT_DIR`·`GIT_WORK_TREE`로 평범한 `git commit`이 E에 착지(`[probe da8eea4]`), S breadcrumb `BLOCKED`, 대조 2건은 tripwire·② BLOCK. U5: 60초 이관 뒤 `async-result`로 재개(`session_shutdown` 75.5s), `async.printWake: false` 오버레이는 전경 유지(73.4s), `&` 자식 3개는 종료 뒤에도 생존(9.6s). 확인 문장의 세 가지(verifier 스폰 1회, 한 메시지의 검증+커밋 1회, `read` `rev` 1회)가 모두 그 항목에 인용돼 있습니다. PR 본문에도 같은 표를 싣습니다. verifier r1(INCOMPLETE)이 지적한 U5의 벽시계 실행 시간 4개와 근거 없는 "about 12s", U1의 프롬프트 길이 한쪽 값을 캡처 확장의 단조 시계 값(7.2s·75.5s·73.4s·9.6s·140s·155s)과 두 스폰의 길이(49,626·49,653)로 고쳤고, `task` 도구 설명 인용의 출처를 밝혔습니다.
- [x] AC2 — 같은 항목이 다섯을 분류합니다: U1 **no problem**, U2 **(a) conflict (#172), (b) residual**, U3 **no problem on omp ≥ `19.6.0`**, U4 **conflict (#173)**, U5 **residual**. 충돌 두 건은 2026-12-18 `gh-loop-issue.mjs decide --kind decision`으로 만든 결정 요청 이슈이고(`action=create`, 열린 gh-loop 이슈 7 → `--cap 8`, 8 → `--cap 9`), 재지 못한 것(`task.pendingJobs` 이관, omp 19.5.1의 `rev`, `.env` 경로·`CDPATH`·`git push`·PTY, `--wait-async`·`--mode json`·실제 `@task.md`·multi-repo sync)은 항목마다 "Not measured"와 이유로 적혀 있습니다.
- [x] AC3 — `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`(2026-12-18, 계약 문서·CHANGELOG 편집 뒤).
