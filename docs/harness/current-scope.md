# Current Scope: subdirectory-session-measurement-178 (P2 thread)

**Created**: 2026-12-22
**Seed**: docs/harness/seed.yaml (task_id 20261222-180609-5999, v4)
**Thread-ID**: T-20261222092703-f3f3
**Thread**: #178 decision B — AGENTS.md notice
**Issue**: #178

## MUST
- 결정 B(2026-12-22, issuecomment-7945188103 · issuecomment-7945228103)에 따라 `AGENTS.md` "Harness Enforcement" 절에 안내 문장을 더하고, `claudedocs/CLAUDEKR.md` 미러와 계약 문서의 분류 문구를 같은 PR에서 맞춥니다.
- 안내는 세 문장을 넘기지 않고, 실리지 않는 것·조건·계속 도는 것을 실측대로 적습니다.
- AC1~AC4(실측·원인·U4 문장·검증)는 앞 스레드에서 충족한 그대로이고, 이 스레드의 변경 뒤에도 성립하는지 다시 확인합니다.

## MUST NOT
- 게이트 코드와 원인을 고치지 않습니다. 새 이슈를 만들지 않고, omp 상류 이슈를 만들거나 댓글을 달지 않습니다(상류 요청은 하지 않기로 했습니다 — 사용자 결정, issuecomment-7945558396).
- PR #179를 head `ce6e009`에서 머지하지 않습니다. 머지·버전 범프·태그·force-push를 하지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`)을 실측으로 바꾸지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/rules/harness-harness_integration_contract.md` Known residual surfaces의 "Sessions started below the repository root (#178)" 항목(줄 80~87)이 재현 절차와 관측을 적습니다(2026-12-22, omp `19.7.1`, `/tmp` 픽스처 S·E, 같은 프롬프트의 도구 호출 열 번, 실행 1 = S, 실행 2 = `S/sub`, 실행 3 = `S/sub` + `-e`). 이 스레드에서 "Measured"·"What the session is given"·"What the gates do"·"Cause"·"Which gates run"·"Not measured" 단락은 바꾸지 않았습니다(`git diff ce6e009 -- .omp/rules/harness-harness_integration_contract.md`는 줄 80의 제목·끝 두 문장과 새 줄 86뿐). 앞 스레드의 verifier가 수치를 픽스처 아티팩트와 대조해 PASS를 냈고(`fb2c194`), 픽스처는 그 뒤 지웠습니다.
- [x] AC2 — 같은 항목이 원인을 본문의 가설 1(omp가 프로젝트 `.omp/`를 세션 디렉터리에서만 찾음 — 확장·규칙·설정)로 가립니다. 인용(`omp://extension-loading.md` "cwd-only; it does not walk ancestors", `omp://rulebook-matching-pipeline.md`, 상류 소스 `discovery/builtin.ts:64-71` `getConfigDirs`)과 가설 2·3의 배제(실행 3, 실행 1·2)는 앞 스레드 그대로입니다.
- [x] AC3 — U4의 문장은 "…: omp does not load the harness extension into a session started below the repository root (measured for #178 — "Sessions started below the repository root" below), so the silence does not depend on this change."입니다(이 스레드에서 바꾸지 않음 — 항목 제목의 앞부분을 그대로 두어 참조가 유지됩니다). 분류는 충돌이었고 결정 요청은 issuecomment-7944657249(`gh-loop:decision:1797930362-18803`)와 PR이 열린 뒤의 재게시 issuecomment-7945104308(`gh-loop:decision:1797931143-26993`)입니다. 사용자 결정은 B입니다(issuecomment-7945188103 · issuecomment-7945228103). 새 이슈는 만들지 않았습니다.
- [x] AC4 — `node --test .omp/extensions/harness/tests/*.test.mjs` → `tests 972 / pass 972 / fail 0`(2026-12-22, 안내 문단·미러·계약 문서 편집 뒤의 작업 트리). 그 뒤의 편집은 계약 문서·CHANGELOG·seed·scope의 상류 요청 문장뿐이라, 문서를 읽는 테스트 파일 넷(`cross-repo`·`docs-drift`·`harness-wiring`·`thread-scope`)을 다시 돌려 52/52를 확인했습니다. 같은 날 그 앞의 전체 실행 두 번은 971/972였고, 실패는 매번 `harness-version-check.test.mjs`의 서로 다른 캐시 창 테스트였습니다(두 번째 실패의 `checkedAt`이 기대보다 약 5.2초 과거 — 그 파일이 주석으로 적어 둔 WSL2 벽시계 뒤로 보정 형태이고, 그 파일 단독 실행은 40/40). 이 변경은 그 테스트가 읽는 파일을 건드리지 않습니다. `node scripts/docs-drift` → `0 errors`(closeout 전에는 "Closeout pending" 경고 1건).
- [x] AC5 — `AGENTS.md:58`에 문단 "**Loaded from the session directory only (#178).**"가 있습니다(제목 구절 + 두 문장): omp는 이 리포의 확장·`harness-*` 규칙·프로젝트 설정(`.omp/config.yml`)을 세션이 시작된 디렉터리의 `.omp/`에서만 찾고 상위 디렉터리에서는 찾지 않으며, 다른 곳(하위 디렉터리)에서 시작한 세션에는 실리지 않아 확장의 세션 게이트가 돌지 않고, git이 실행하는 `.githooks/` 훅은 이와 무관하며(pre-commit·post-commit 실측), 세션 디렉터리에 `.omp/extensions/harness/`가 없으면 사용자에게 알리고 그것이 있는 디렉터리의 세션에서 진행한다는 내용입니다. 하위 디렉터리 세션 도달 확인(2026-12-22, omp `19.7.1`): 이 워크트리의 `docs/`에서 `omp render-system -p`를 돌린 출력에 그 문단이 1회 있고 `# Harness core`와 `<domain-rules>`는 0회입니다. 이종 모델 리뷰(adversary, `openai-codex/gpt-6-astra`) 1회: PASS, high 이상 0. medium 2건(하위 디렉터리에 자체 `.omp/`가 있거나 확장을 `-e`·사용자 수준으로 실은 경우까지 "셋 다 없다"고 단정한 문장, 재지 않은 pre-push·post-merge까지 배제하는 "only")과 low 1건(계약 문서의 "the one harness file")을 반영한 문장입니다.
- [x] AC6 — `claudedocs/CLAUDEKR.md:69`에 같은 문단의 한국어 미러가 같은 위치(집행 표 바로 아래, "커밋 집행은 …" 앞)에 있습니다. 헤더는 `AGENTS.md`를 바꾼 커밋 `e1c76df`에서 `status: stale`이었고(리포 선례 `a626227` → `ef17de3`), `AGENTS.md`를 건드리지 않는 이 후속 커밋에서 `source_commit_hash: e1c76df8cbe2f16e5caaec6ad02b19b7654c1d16`(`git log -1 --format=%H -- AGENTS.md`의 값), `last_sync_date: 2026-12-22`, `status: synced`로 재스탬프했습니다. 재스탬프 뒤 `node scripts/docs-drift` → `0 errors`("Reference doc claims synced but is stale" 없음, closeout 전 "Closeout pending" 경고 1건).
- [x] AC7 — 계약 문서 줄 80의 제목이 "said in `AGENTS.md` since the #178 decision (reported as a conflict on 2026-12-22; user decision B); the absence itself stays a residual"이고, 새 단락(줄 86) "Since the #178 decision (… advisory, not enforcement)"가 문단의 내용, 도달 확인, 남는 것(안내는 에이전트가 읽고 따라야 하고 하위 디렉터리 세션을 막는 것은 없음, 에이전트의 확인은 디렉터리를 읽을 뿐 세션이 실은 것을 읽지 않음, 에이전트가 실제로 멈추는지는 재지 못함)을 적습니다. 기계적 집행에는 omp의 변경이 있어야 하고 cwd-only는 omp의 의도된 동작이라는 근거: `omp://settings.md:30` "Native project settings are intentionally scoped to the process working directory's `.omp/` folder — settings discovery does **not** walk ancestor directories", can1357/oh-my-pi #15067(확장 작성 가이드의 조상 탐색 약속을 문서 불일치로 보고, 2026-11-27 completed로 종료), #10607(MCP 설정의 같은 요청, triage가 "a maintainer decision" 필요로 적은 뒤 stale로 2026-11-25 not planned 종료) — 세 건 모두 `gh issue view`와 omp 문서에서 직접 읽었고 adversary도 축자로 확인했습니다. 같은 단락이 "상류 요청은 하지 않는다(사용자 결정, issuecomment-7945558396)"고 적고, 하네스 쪽 대응은 이 안내까지라고 적습니다. `CHANGELOG.md:7`도 같은 내용으로 고쳤습니다.
