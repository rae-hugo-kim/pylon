# Current Scope: friction-audit-baseline-162

**Created**: 2026-12-16
**Seed**: docs/harness/seed.yaml (task_id 20261216-045524-141b, v2)
**Issue**: #162

## MUST
- `KNOWN_PROVIDERS`에 `omp://providers.md` 표의 누락 id와 `google-ai-ultra`(범위 보충 댓글)를 더하고, 기준 버전 주석에는 실제로 읽은 버전을 적습니다.
- 서비스 티어 접미를 omp가 받는 자리에서 읽게 하고(v2: 산문의 셀렉터 표기 — 에이전트 `model:`·`modelRoles`에서는 omp가 받지 않으므로 벗기지 않습니다), 접미 목록은 문서·소스에서 확인한 것만 넣습니다. 테스트를 더합니다.
- `harness-surface.md`의 축 1·2·3·4·6을 이슈 근거 절의 항목으로 갱신합니다.
- `friction.mjs releases`가 릴리스별 큐레이션 불릿 수(`^- ` 줄, `What's Changed` 앞까지)를 `releases.json`과 출력에 싣고, `SKILL.md` 2단계가 그 수를 기준으로 삼게 합니다.
- 19.5.1 서술과 설치 버전(19.6.0)의 차이, 접미 목록의 출처를 PR에 적습니다.

## MUST NOT
- `friction.mjs models`의 판정 로직, `harness-skill-tune` 지적 17건, 감사 자동화(#31), `baseline.json`은 고치지 않습니다.
- `harness-surface.md`의 축 5·7·8·9와 보고 형식, `.omp/rules/harness-agent_routing.md:42`(#110)는 고치지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `KNOWN_PROVIDERS`는 92 → 106개입니다. 2026-12-16 omp 19.6.0에서 `omp://providers.md` 표의 고유 id 97개와 대조한 결과 누락 `[]`입니다(더한 표 id 11개: `arkanecloud`·`bifrost`·`chutes`·`coralbricks-subscription`·`kiro`·`liquid`·`minimax-cn`·`modal`·`nace`·`refuseless`·`verda`). 업스트림 `v19.5.1` 태그의 `docs/providers.md` 표도 같은 97개 집합입니다. 표 밖의 `google-ai-ultra`(`v19.4.10`, 호스트 카탈로그에 채팅 모델 4개), `antigravity-cli`(`v18.20.2`), `kimi-code-global`(`v19.4.1`, providers.md 본문)을 더했고 셋 다 `v19.6.0` 카탈로그에 프로바이더 KDL이 있습니다. 테스트 "a rule naming a provider added through omp 19.6.0 …"이 14개 id 각각에 대해 규칙 본문 참조가 `RULE-MODEL`/`provider-missing`으로 잡히는 것을 고정합니다(`google-ai-ultra/gemini-4-neon` 포함; 구현 전 RED는 지적 0건).
- [x] AC2 — 접미 목록의 출처는 `omp://models.md:942-943`(19.6.0)과 `v19.6.0` 소스(`packages/coding-agent/src/config/model-selector.ts`의 `splitThinkingSuffix`·`splitSpeedSuffix`, `config/service-tier.ts`의 `MODEL_SPEEDS`)입니다: thinking `off|minimal|low|medium|high|xhigh|max|persistent|auto|inherit`, speed `fast|ultrafast|slow|std`, 순서 무관. 리뷰 r1(지적 1, medium)과 소스 확인으로 받는 자리를 나눴습니다 — omp는 speed를 `--model`·`/model`·`/switch`·`^` 멘션 셀렉터에서만 떼고 에이전트 `model:`·`modelRoles`를 푸는 패턴 파서는 thinking만 뗍니다(`omp://task-agent-discovery.md:322-323`). 테스트 "a prose reference written as a CLI selector …": 규칙 본문의 `openai-codex/gpt-6-astra:fast`·`:std`·`:xhigh:fast`·`:ultrafast:persistent`는 지적이 없고, 은퇴 프로바이더의 `…:high:fast`·`…:slow:low`는 `RULE-MODEL`/`provider-missing`으로 잡힙니다(HEAD 코드에서는 접미 둘인 토큰을 인식하지 못해 지적 0건 — RED). 테스트 "an agent model and a role target carry a thinking level only …": `model: …:persistent`가 `resolved`(HEAD에서는 `model-missing` — RED), `local/llama3.2:3b:high` → `local/llama3.2:3b`, 그리고 `model: …:fast`·`…:high:fast`와 롤 대상 `…:fast`는 `model-missing`입니다. 이슈 범위 2의 문장("`stripLevel`이 서비스 티어 접미도 벗기게")과 다른 점이므로 머지 결정 요청에 선택지로 올립니다. `persistent`는 19.6.0이 더한 thinking 접미로, 이슈가 이름 짓지 않았지만 같은 목록의 미러라 함께 넣었습니다.
- [x] AC3 — `references/harness-surface.md` 축 1(`xd://` 디바이스 쓰기 삭제, bash 도구 명령·`details.toolCommands[]`·`parentToolCallId`), 축 2(sloppy `@@:open <path>`, `help://read/sources`·`help://read/urls`, `git://`, `artifact://N` → `local://N.log`), 축 3(입력 `cwd`·`async` 제거, `details.backgroundJobs`, 전경 창 60초), 축 4(`task.maxRecursionDepth`, frontmatter `skills`·`mcp`·`memory`, 롤 `memory`·`judge`), 축 6(`omp render-system`, `omp -p --output-schema`·`--wait-async`)이 이슈 근거 절의 항목을 담습니다. 2026-11-17 감사 D5의 이월 항목(확장 이벤트 `session_before_shutdown`·`session_clear`와 SDK 세션 이벤트 `agent_pause`, eval `commit` 네임스페이스, `;` 목록, `task.steps`·제거된 필드, `widget` 롤)도 같은 줄에 넣었습니다. 19.5.1 서술과 다른 곳: `read`의 `rev` 입력은 `v19.6.0`에서 제거돼 `git://show/<rev>:<path>`로 적었고(v19.6.0 릴리스 노트 "Removed the `read` tool's `rev` parameter"), bash 입력 `env`는 19.6.0 문서에 없어(`omp://tools/bash.md:34` "There is no `env` input") 하네스가 읽는 잔존 필드로만 적었습니다(리뷰 r1 지적 2). 각 항목의 버전은 릴리스 노트 또는 설치 문서(`omp://tools/bash.md:87,229,258`, `omp://tools/task.md:206`, `omp://task-agent-discovery.md:30`, `omp://settings.md:540`, `omp://sdk.md:242`)에서 확인했습니다.
- [x] AC4 — `friction.mjs releases --from 18.22.0 --to 19.5.1` 실측(2026-12-16): 첫 줄 `구간 18.22.0 → 19.5.1: 릴리스 23개 / 읽은 수 23개 -> …`, 둘째 줄 `큐레이션 불릿 2474개: v18.22.1 113 · v18.22.2 71 · … · v19.5.1 66` — 합과 릴리스별 23개 값이 2026-12-12 감사가 `awk`로 센 값(합 2,474)과 일치합니다. `releases.json`에는 `releases[].bullets`와 `bullets_total`이 실립니다. `SKILL.md` 2단계는 scout의 묶음별 집계를 이 수와 대조하고 스크립트의 수를 기준으로 삼습니다. 테스트 `curatedBulletCount …`(하위 불릿·PR 목록·`New Contributors`·CRLF)와 `CLI: releases reports …`(`gh` 스텁으로 출력·JSON 확인).
- [x] AC5 — `node --test .omp/extensions/harness/tests/harness-friction.test.mjs` → 20 pass / 0 fail(2026-12-16, 마지막 코드 편집 뒤; 새 테스트 5건은 HEAD의 `friction.mjs`에 돌려 RED 확인). `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`.
