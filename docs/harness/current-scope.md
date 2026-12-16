# Current Scope: adversary-gemini-restore-166

**Created**: 2026-12-16
**Seed**: docs/harness/seed.yaml (task_id 20261216-091530-a66e, v1)
**Issue**: #166

## MUST
- 범위 1의 실측 세 가지를 설계·구현보다 먼저 하고 결과를 PR에 적습니다.
- `.omp/agents/adversary-gemini.md`를 더하고(`adversary.md` 미러), `reviewer.md`·규칙·스킬·`AGENTS.md`·`claudedocs/CLAUDEKR.md`·`scripts/harness-sync.sh`·`CHANGELOG.md`를 6종 에이전트와 3인 패널로 맞춥니다.
- 고정 모델 멤버(`adversary-opus`·`adversary-gemini`)의 마지막 `model_change`가 고정값과 다르면 reviewer가 `failed`로 기록하는 규칙을 넣고(사용자 결정 2026-12-16), 격리 오버레이로 동작을 잽니다.
- `review-gate`가 `google-ai-ultra/gemini-4-neon`을 gemini 계열로 읽는 것을 테스트로 고정합니다.
- Ultra 월 한도의 실측·리뷰 라운드 전후 값을 PR에 적습니다.

## MUST NOT
- 게이트 로직, `@advisor` 롤, `code-reviewer` 모델, `modelRoles`, 호스트 설정(`~/.omp`)을 고치지 않습니다.
- `scripts/harness-sync.sh`의 퇴역 메커니즘, 소비 리포 동기화, `adversary-opus`의 거취, 패널 인원 재평가, 구글 약관 판단은 다루지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — 실측 세 가지(2026-12-16, omp 19.6.0)를 이슈 댓글 `#issuecomment-7764353275`에 기록했고 PR 본문 "실측" 절에 같은 수치로 옮깁니다. (1-1) `adversary-gemini`는 `google-ai-ultra/gemini-4-neon`(thinking `high`)으로 5분 5초·도구 호출 18회에 완주해 `Verdict: PASS WITH NOTES`와 `file:line` 근거를 냈고(`model_change` 2건 모두 그 모델), Ultra 월 한도는 0.5% → 0.9%(4분 뒤 1%)였습니다. (1-2) `--config` 오버레이 `disabledProviders: [google-ai-ultra]`에서 같은 멤버가 에러 없이 부모 모델 `anthropic/claude-fable-5-1`로 3분 32초에 `completed`됐습니다(`model_change` 1건, `resolvedModelIsFallback: false`) — 조용한 대체가 재현돼 결정 요청(nonce `1797410335-1052`)으로 멈췄고, 사용자가 선택지 1을 고정 모델 멤버 전체에 적용하기로 했습니다. 로그인이 없는 빈 프로필은 부모 세션을 띄울 수 없어 서브에이전트 경로를 재지 못했고(최상위는 `No API key found for google-ai-ultra.`), 한도 소진은 `v19.4.10` 릴리스 노트 인용으로 대신했습니다. (1-3) `review-gate`는 `["anthropic/claude-fable-5-1","google-ai-ultra/gemini-4-neon"]`을 exit 0(두 계열), gemini 두 개는 exit 2(`single-family`)로 판정합니다.
- [x] AC2 — `.omp/agents/adversary-gemini.md`의 frontmatter는 `name: adversary-gemini`·`description`·`model: "google-ai-ultra/gemini-4-neon"`·`thinkingLevel: high`·`tools: read, bash, grep, glob`입니다. frontmatter 아래 본문을 `cmp`로 비교한 결과 `adversary.md` == `adversary-gemini.md` == `adversary-opus.md`입니다(본문의 `the other panel member`를 `members`로 되돌려 세 파일에 같은 바이트로 반영).
- [x] AC3 — `reviewer.md`(설명 3 members, `spawns`, 패널 절·표·스폰 템플릿, `ALL three`, 행 스키마 소스 수, Cross-Validation 소스, 멤버 실패 처리, 산출물, element 3 예시, 보고 템플릿), `harness-agent_routing.md`(6종·`227-233`, 상시 3명, `spawns`, 패널 3명, adversary 모델 선택, 패널 절의 복원 근거), `harness-adversarial_review.md`(패널 3명, 멤버 3, 라우팅 프로브, 6종), `harness-harness_integration_contract.md`(6종·three members·3-member·six), `harness-check/SKILL.md`, `harness-surface.md`, `AGENTS.md`, `claudedocs/CLAUDEKR.md`를 맞췄습니다. `cac4eaf`의 14개 파일을 대조했고 `harness-code_review_policy.md`의 `reviewer.md` 줄 참조(`93-95`·`171-176`·`189`)도 현재 줄로 고쳤습니다. `상시 2`·`패널 2명`·`five harness`·`2-member`·`two-member`·`5종`은 `CHANGELOG.md`의 #135·#159 이력 항목과 감사 문서(`docs/harness/*-2026-10-06.md`의 무관한 "5종") 밖에 남아 있지 않습니다. `CLAUDEKR.md`는 `ef17de3`에서 `source_commit_hash: a626227…`·`status: synced`로 재스탬프했습니다.
- [x] AC4 — `scripts/harness-sync.sh:230`에 `".omp/agents/adversary-gemini.md"`가 있습니다(에이전트 블록 227-233). `review-gate.test.mjs`의 "het: #166 google-ai-ultra/gemini-4-neon is the gemini family …"가 claude+gemini 통과, gpt+gemini 통과, 3인 패널 전체 배열 통과, 그리고 `google-ai-ultra/gemini-4-neon`과 프로바이더 없는 `gemini-2.5-pro`는 한 계열(exit 2, `single-family`)임을 고정합니다(리뷰 r1 노트로 같은 프로바이더 쌍을 교차 프로바이더 쌍으로 바꿨습니다). 게이트 로직은 바꾸지 않았습니다(`git diff dc0b87c...HEAD -- .omp/extensions/harness/gates` 빈 출력).
- [x] AC5 — `node .omp/skills/harness-friction/scripts/friction.mjs models`: `.omp/agents/adversary-gemini.md:4` `google-ai-ultra/gemini-4-neon` 고정값 "해석됨", `AGENT-MODEL`·`AGENT-PROSE` 지적 0건입니다. 남은 지적 1건은 기존 `RULE-MODEL` `harness-agent_routing.md:42` `openai-codex/gpt-5.6-sol`(#110, 비범위)입니다.
- [x] AC6 — `node --test .omp/extensions/harness/tests/*.test.mjs` → 931 pass / 0 fail(2026-12-16, 마지막 코드 편집 `daf7473` 뒤). `node scripts/docs-drift` → 0 errors: 구현 직후 `[docs:drift] OK (0 errors, 0 warnings)`였고, 이 scope를 쓴 뒤에는 closeout 전까지 `Closeout pending` 경고 1건(AC 전부 체크 + seed `approved`)이 나옵니다.
- [x] AC7 — `reviewer.md` Pass 2에 "Pinned-model rule"(고정값과 마지막 `model_change`를 그대로 비교, 다르면 `status: failed`·`failure: "requested <pin>, ran <last model>"`·`verdict: null`·`findings: []`, Cross-Validation 제외)과 Completed 정의·Constraints·Failure_Modes의 대응 문구를 넣었고, `harness-agent_routing.md` 패널 절 "고정 모델 불일치"와 `harness-adversarial_review.md` 불변식 1에 같은 규칙을 적었습니다. 격리 오버레이 실측(2026-12-16, 클론 `/tmp/ghloop166-probe/repo`에 구현 diff를 staged로 두고 새 `omp -p --config overlay-disabled.yml` 세션이 reviewer를 스폰 — r1 후속 수정 전의 diff `f0368c83…`이고, 산출물 사본은 `docs/reviews/166-overlay/`에 있습니다): reviewer가 3명을 스폰했고 `review-2026-12-16-182015.panel.jsonl`의 `adversary-gemini` 행이 `requested_model: google-ai-ultra/gemini-4-neon`, `models: ["anthropic/claude-fable-5-1"]`, `status: failed`, `failure: "requested google-ai-ultra/gemini-4-neon, ran anthropic/claude-fable-5-1"`, `verdict: null`, finding 0건입니다(트랜스크립트 `model_change` 1건, `resolvedModelIsFallback: false`, `task-result`는 `completed`). 사이드카 models 배열은 `["anthropic/claude-fable-5-1","openai-codex/gpt-6-astra","anthropic/claude-opus-5-5"]`로 reviewer 자신과 완료 멤버 2명의 것만 담겼습니다 — 대체된 모델이 reviewer 자신의 모델과 같아 배열만으로는 구분되지 않으므로, 판정 근거는 그 행의 `failed`와 보고서의 "finding 미채택"입니다. `adversary-opus`는 고정값과 같아(`anthropic/claude-opus-5-5` ×2) `ok`였습니다.

## 확인 문장 (이슈 #166)

코드 커밋 `a626227` 앞의 reviewer 3-pass r1(`docs/reviews/review-2026-12-16-183154`, diff `d4b95188…`, PASS WITH NOTES)에서 성립했습니다. 이 워커 세션(depth 0, 새 에이전트 파일이 생기기 전에 시작)이 `task` 도구로 reviewer를 스폰했고, reviewer는 디스크의 `reviewer.md` `spawns`를 읽어 3명을 한 batch로 스폰했습니다. `.panel.jsonl`의 adversary 멤버는 `adversary`(`openai-codex/gpt-6-astra`)·`adversary-opus`(`anthropic/claude-opus-5-5`)·`adversary-gemini`(`google-ai-ultra/gemini-4-neon`) 3명이고, `adversary-gemini`의 트랜스크립트는 `model_change` 2건과 assistant 메시지 18건이 모두 그 모델입니다. Ultra 월 한도는 r1 앞 1% → 뒤 1.9%였습니다.
