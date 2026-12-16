# Current Scope: friction-audit-baseline-162

**Created**: 2026-12-16
**Seed**: docs/harness/seed.yaml (task_id 20261216-045524-141b, v1)
**Issue**: #162

## MUST
- `KNOWN_PROVIDERS`에 `omp://providers.md` 표의 누락 id와 `google-ai-ultra`(범위 보충 댓글)를 더하고, 기준 버전 주석에는 실제로 읽은 버전을 적습니다.
- `stripLevel`이 서비스 티어 접미를 벗기게 하고, 접미 목록은 문서·소스에서 확인한 것만 넣습니다. 테스트를 더합니다.
- `harness-surface.md`의 축 1·2·3·4·6을 이슈 근거 절의 항목으로 갱신합니다.
- `friction.mjs releases`가 릴리스별 큐레이션 불릿 수(`^- ` 줄, `What's Changed` 앞까지)를 `releases.json`과 출력에 싣고, `SKILL.md` 2단계가 그 수를 기준으로 삼게 합니다.
- 19.5.1 서술과 설치 버전(19.6.0)의 차이, 접미 목록의 출처를 PR에 적습니다.

## MUST NOT
- `friction.mjs models`의 판정 로직, `harness-skill-tune` 지적 17건, 감사 자동화(#31), `baseline.json`은 고치지 않습니다.
- `harness-surface.md`의 축 5·7·8·9와 보고 형식, `.omp/rules/harness-agent_routing.md:42`(#110)는 고치지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `KNOWN_PROVIDERS`는 92 → 106개입니다. 2026-12-16 omp 19.6.0에서 `omp://providers.md` 표의 고유 id 97개와 대조한 결과 누락 `[]`입니다(더한 표 id 11개: `arkanecloud`·`bifrost`·`chutes`·`coralbricks-subscription`·`kiro`·`liquid`·`minimax-cn`·`modal`·`nace`·`refuseless`·`verda`). 업스트림 `v19.5.1` 태그의 `docs/providers.md` 표도 같은 97개 집합입니다. 표 밖의 `google-ai-ultra`(`v19.4.10`, 호스트 카탈로그에 채팅 모델 4개), `antigravity-cli`(`v18.20.2`), `kimi-code-global`(`v19.4.1`, providers.md 본문)을 더했고 셋 다 `v19.6.0` 카탈로그에 프로바이더 KDL이 있습니다. 테스트 "a rule naming a provider added through omp 19.6.0 …"이 14개 id 각각에 대해 규칙 본문 참조가 `RULE-MODEL`/`provider-missing`으로 잡히는 것을 고정합니다(`google-ai-ultra/gemini-4-neon` 포함; 구현 전 RED는 지적 0건).
- [x] AC2 — 에이전트 `model: "openai-codex/gpt-6-astra:fast"`가 `resolved`입니다(구현 전 RED: `model-missing`). 접미 목록은 `omp://models.md:942-943`(19.6.0)에서 가져왔습니다: thinking `off|minimal|low|medium|high|xhigh|max|persistent|auto|inherit`, speed `fast|ultrafast|slow|std`, 각 하나씩 순서 무관. 테스트 "a service-tier suffix is a selector suffix …"이 `:fast`·`:ultrafast`·`:slow`·`:std`·`:high:fast`·`:fast:high`·`:persistent`·`:persistent:std`의 해석, `local/llama3.2:3b:fast` → `local/llama3.2:3b`, `modelRoles`의 `:xhigh:fast`, 규칙 본문의 `provider/model:high:fast` 인식(해석되는 참조는 비지적, 은퇴 프로바이더는 지적), 그리고 `:turbo`(omp 접미 아님)·`:fast:std`(티어 둘)가 벗겨지지 않아 `model-missing`인 것을 고정합니다. `persistent`는 19.6.0이 더한 thinking 접미로, 이슈가 이름 짓지 않았지만 같은 목록의 미러라 함께 넣었습니다(PR에 명시).
- [x] AC3 — `references/harness-surface.md` 축 1(`xd://` 디바이스 쓰기 삭제, bash 도구 명령·`details.toolCommands[]`·`parentToolCallId`), 축 2(sloppy `@@:open <path>`, `help://read/sources`·`help://read/urls`, `git://`, `artifact://N` → `local://N.log`), 축 3(입력 `cwd`·`async` 제거, `details.backgroundJobs`, 전경 창 60초), 축 4(`task.maxRecursionDepth`, frontmatter `skills`·`mcp`·`memory`, 롤 `memory`·`judge`), 축 6(`omp render-system`, `omp -p --output-schema`·`--wait-async`)이 이슈 근거 절의 항목을 담습니다. 2026-11-17 감사 D5의 이월 항목(수명 주기 이벤트 3종, eval `commit` 네임스페이스, `;` 목록, `task.steps`·제거된 필드, `widget` 롤)도 같은 줄에 넣었습니다. 19.5.1 서술과 다른 한 곳: `read`의 `rev` 입력은 `v19.6.0`에서 제거돼 `git://show/<rev>:<path>`로 적었습니다(v19.6.0 릴리스 노트 "Removed the `read` tool's `rev` parameter"). 각 항목의 버전은 릴리스 노트 또는 설치 문서(`omp://tools/bash.md:87,229,258`, `omp://tools/task.md:206`, `omp://task-agent-discovery.md:30`, `omp://settings.md:540`)에서 확인했습니다.
- [x] AC4 — `friction.mjs releases --from 18.22.0 --to 19.5.1` 실측(2026-12-16): 첫 줄 `구간 18.22.0 → 19.5.1: 릴리스 23개 / 읽은 수 23개 -> …`, 둘째 줄 `큐레이션 불릿 2474개: v18.22.1 113 · v18.22.2 71 · … · v19.5.1 66` — 합과 릴리스별 23개 값이 2026-12-12 감사가 `awk`로 센 값(합 2,474)과 일치합니다. `releases.json`에는 `releases[].bullets`와 `bullets_total`이 실립니다. `SKILL.md` 2단계는 scout의 묶음별 집계를 이 수와 대조하고 스크립트의 수를 기준으로 삼습니다. 테스트 `curatedBulletCount …`(하위 불릿·PR 목록·`New Contributors`·CRLF)와 `CLI: releases reports …`(`gh` 스텁으로 출력·JSON 확인).
- [x] AC5 — `node --test .omp/extensions/harness/tests/harness-friction.test.mjs` → 19 pass / 0 fail(2026-12-16, 마지막 코드 편집 뒤; 새 테스트 4건은 구현 전 RED 확인). `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`.
