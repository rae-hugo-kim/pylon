# Current Scope: reviewer-nesting-depth-159

**Created**: 2026-12-12
**Seed**: docs/harness/seed.yaml (task_id 20261212-093611-2843, v1)
**Issue**: #159

## MUST
- `.omp/config.yml`에 `task.maxRecursionDepth: 2`를 두고 이유를 주석으로 적습니다.
- `gates/harness-version-check.mjs`에 재귀 캡 프로브를 더합니다 — 세션 루트의 유효 설정 `task.maxRecursionDepth`가 0~1이면 `HARNESS REVIEWER NESTING OFF`와 수정 방법을 내고, 음수와 1 초과는 침묵합니다(#139 프로브와 같은 경로·주기, 마커 없음).
- "기본 2" 서술을 "omp 19.4.0부터 기본 1, 이 하네스는 2를 요구"로 고칩니다(`.omp/agents/reviewer.md` Pass 0, `.omp/rules/harness-agent_routing.md`).
- 오버레이 없이 이 워크트리에서 띄운 depth 0 세션으로 reviewer를 스폰해 패널 2인과 code-reviewer가 뜨는지 실측합니다.

## MUST NOT
- 프로토콜을 depth 0 직접 스폰으로 다시 쓰지 않습니다(B). `.omp/config.yml`을 sync 화이트리스트에 넣지 않습니다.
- #139 프로브의 판정과 문구를 바꾸지 않습니다(읽는 방법만 두 프로브가 공유합니다).
- 계약 문서·CHANGELOG·audit에서 이 이슈 밖의 줄을 고치지 않습니다. `AGENTS.md`는 고치지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/config.yml:34-35`에 `task:` / `maxRecursionDepth: 2`. 오버레이 없이 이 워크트리에서 띄운 새 세션(`omp -p --wait-async`, 2026-12-12 두 번)이 `omp config get task.maxRecursionDepth`를 실행해 `AC1_VALUE: 2`를 출력했습니다(리뷰 보고서 `docs/reviews/review-2026-12-12-184530.md`·`review-2026-12-12-190035.md`의 Pass 0·검증 절에도 `2`로 기록). 대조: 설정 파일이 없는 임시 디렉터리에서는 호스트 기본값 `1`을 읽습니다.
- [x] AC2 — `tests/recursion-depth-probe.test.mjs`: "maxRecursionDepth 1 (the omp 19.4.0+ default): the reminder names the fix and repeats on every call"(세션 시작·턴 시작·수동 실행), "the warning boundary is omp's own: 0..1 leaves the reviewer without `task`, negative or above 1 does not"(0·1·0.5 경고, 2·3·16·-1·-2·1.5 침묵), "only a numeric `value` reminds …", "both config reminders can be due at once …", "runs before the source-repo skip …". 구현 전 실행은 RED였습니다(9건 중 6건 실패). 공유 설정 읽기(실행당 1회, 실패·정지·부재 시 침묵)는 `tests/selective-commit-probe.test.mjs`가 고정합니다. 호스트 omp 19.5.1로 게이트를 직접 돌린 결과: 이 워크트리는 침묵, 기본값 디렉터리는 `HARNESS REVIEWER NESTING OFF: … reads \`1\` …`, `.omp/config.yml`에 2를 넣으면 다시 침묵.
- [x] AC3 — 오버레이 없는 depth 0 세션이 `reviewer`를 스폰했고, reviewer(depth 1)가 `adversary`·`adversary-opus`·`code-reviewer`(depth 2)를 중첩 스폰해 사이드카를 남겼습니다. r1 `docs/reviews/review-2026-12-12-184530.json`(PASS WITH NOTES, hash `d7dea63e…`), r2 `docs/reviews/review-2026-12-12-190035.json`(PASS WITH NOTES, hash `f3ddeaf2…`). 두 사이드카의 models는 `["anthropic/claude-fable-5-1", "openai-codex/gpt-6-astra", "anthropic/claude-opus-5-5"]`이고 `.panel.jsonl`에 self·adversary·adversary-opus·code-reviewer 4행이 있습니다(이종성 CONFIRMED). 대조 실측: `--config` 오버레이로 값을 1로 준 depth 0 세션이 스폰한 reviewer는 `task` 도구가 없어 "no task tool: review NOT performed"를 돌려줬습니다.
- [x] AC4 — `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`(2026-12-12, 마지막 편집 뒤). `node --test .omp/extensions/harness/tests/*.test.mjs` → 921 pass / 0 fail.
