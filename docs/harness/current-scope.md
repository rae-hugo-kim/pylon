# Current Scope: subdirectory-session-measurement-178

**Created**: 2026-12-22
**Seed**: docs/harness/seed.yaml (task_id 20261222-180609-5999, v1)
**Issue**: #178

## MUST
- 리포 루트 세션과 하위 디렉터리 세션을 omp 19.7.1에서 디렉터리만 다르게 돌려 대조하고, 절차와 관측을 통합 계약 문서 Known residual surfaces에 날짜·버전과 함께 적습니다.
- 원인을 omp 문서·소스 인용이나 실측으로 가립니다. 가리지 못한 것은 "Not measured"와 이유로 적습니다.
- 결과를 "문제 없음 / 잔존면 / 충돌"로 분류합니다. 충돌이면 고치지 않고 이슈 #178에서 결정 요청으로 묻습니다.
- 계약 문서 U4의 "was not investigated" 문장을 결과로 고칩니다.

## MUST NOT
- 게이트 코드와 원인을 고치지 않습니다. 새 이슈를 만들지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`)을 실측으로 바꾸지 않습니다. 환경 변수를 영속 셸에 export하지 않습니다. 중첩 세션이 `report_issue`를 호출하게 두지 않습니다.
- linked worktree·중첩 리포에서 시작한 세션을 재지 않습니다(비범위).
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/rules/harness-harness_integration_contract.md` Known residual surfaces의 새 항목 "Sessions started below the repository root (#178)"가 재현 절차와 관측을 적습니다. 절차: 2026-12-22, omp `19.7.1`(WSL2), 이 리포 `46c8162`를 `/tmp`에 S·E로 복제(`core.hooksPath=.githooks`, 복제된 그대로의 닫힌 seed, 준비 커밋 없음), S의 루트와 `S/sub`에 같은 프로브 파일, 실행마다 같은 경로의 새 복사본과 같은 프롬프트(도구 호출 열 번), `omp -p --no-session --no-title --tools=bash,read,write,edit,task` + 캡처 확장, `HARNESS_DEBUG=1`, `PI_AUTO_QA=0`, `dev.autoqa: false`·memory off 오버레이. 실행 1은 S, 실행 2는 `S/sub`(디렉터리만 다름), 실행 3은 `S/sub` + `-e <S>/.omp/extensions/harness/index.ts`. 관측: (a) 모델 없는 대조 — `omp render-system -p`에서 `harness-core` 블록과 `<domain-rules>`(28개)가 S에는 있고 `S/sub`에는 없으며 `AGENTS.md`·스킬·task 에이전트는 같음, 프로젝트 설정 계층이 S는 `.omp/config.yml`의 키이고 `S/sub`는 `{}`(`commit.enabled` `false`/`true`, `edit.mode` `hashline`/`sloppy`, `task.maxRecursionDepth` `2`/`1`), `S/docs/rules`도 `S/sub`와 같음. (b) 게이트 — 읽지 않은 파일 `write`, 다른 리포 E로의 `write`, `git commit --no-verify`를 S는 `HARNESS BLOCK`으로 막고 `S/sub`는 통과(커밋 `2058751` 착지), mermaid 경고·`backpressure-status`·read-log·breadcrumb은 S에만, 평범한 `git commit`은 둘 다 pre-commit 훅의 `acceptance-gate`가 차단. (c) 상태 — 실행 1 뒤 `S/.omp/harness-state/`에 다섯 파일, 실행 2 뒤 `S/sub` 아래 `.omp/` 없음·`S/.omp/harness-state/`에는 훅 게이트 3종의 `hook-debug.log`뿐. 중첩 세션 3회, `report_issue` 호출 0건. 같은 항목의 "Which gates run in such a session"이 돌지 않는 게이트(확인한 것과 같은 이유로 없는 것)와 도는 것(git 경계의 `pre-commit`·`post-commit`)을 나눠 적어 확인 문장을 충족합니다.
- [x] AC2 — 같은 항목이 원인을 본문의 가설 1(omp가 프로젝트 `.omp/`를 세션 디렉터리에서만 찾음)로 가리고, 범위가 확장·규칙·설정 셋임을 적습니다. 인용: `omp://extension-loading.md`(19.7.1) "The project root is the native provider's `.omp` directory (`SOURCE_PATHS.native.projectDir`), cwd-only; it does not walk ancestors", `omp://rulebook-matching-pipeline.md` "project rules: `<cwd>/.omp/rules/*.{md,mdc}` when the cwd's `.omp/` directory is non-empty", 소스 can1357/oh-my-pi 태그 `v19.7.1`의 `packages/coding-agent/src/discovery/builtin.ts:64-71`(`getConfigDirs`가 `ifNonEmptyDir(ctx.cwd, PATHS.projectDir)`만 넣고 `loadExtensionModules`·`loadRules`·`loadSettings`가 그 목록을 돎). 가설 2(확장은 실리는데 경로 판정이 빠짐)는 실행 3으로 배제 — 같은 `index.ts`를 직접 실은 `S/sub` 세션에서 세 호출이 S와 같이 막혔고 상태가 `S/sub/.omp/harness-state/`(read-log·breadcrumb)와 `S/.omp/harness-state/`(`backpressure-status`·`test-history.json`)에 적힘. 가설 3(측정 구성의 산물)은 실행 1·2가 디렉터리만 달랐다는 것으로 배제. 재지 못한 것은 "Not measured"에 이유와 함께 적음(pre-push·post-merge, 인터랙티브 세션·서브에이전트, eval `commit` 경로, 오래된 `PASS`, 비어 있지 않은 `S/sub/.omp/`가 생긴 뒤의 탐색, `omp --cwd`, 다른 omp 버전).
- [x] AC3 — U4의 문장이 "…: omp does not load the harness extension into a session started below the repository root (measured for #178 — "Sessions started below the repository root" below), so the silence does not depend on this change."로 고쳐졌습니다(`git diff --word-diff`로 그 줄의 다른 부분이 바뀌지 않았음을 확인). 분류는 **conflict**이고 항목 제목에 "reported in #178 as a decision request (2026-12-22), not fixed"로 적었습니다. 결정 요청은 이슈 #178의 댓글 issuecomment-7944657249(`gh-loop:decision:1797930362-18803`, 질문·실측 표·선택지 A/B/C·추천 B)입니다. 새 이슈는 만들지 않았습니다.
- [x] AC4 — `node --test .omp/extensions/harness/tests/*.test.mjs` → `tests 972 / pass 972 / fail 0`(2026-12-22, 계약 문서·CHANGELOG 편집 뒤), `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`(같은 시점, seed·scope 작성 전).
