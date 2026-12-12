# Handoff 2026-12-12 — omp 19.5.1 누적 패치(18.22.1~19.5.1) 대비 하네스 마찰 감사

- 발신: omp 리포 메인 세션 (2026-12-12, 호스트 설치 버전 `omp 19.5.1`, 대조 대상 `v18.22.1` ~ `v19.5.1`)
- 수신: omp 리포(하네스 SoT) 후속 작업 세션 (사이클 ①~⑦ 분할 제안)
- 상태: 분석 완료, 분할안 승인(2026-12-12, 사용자) — 이슈 발행 내역은 §10에 있습니다.
- 역할: `seed.yaml`의 전신(pre-seed 입력) — 이슈 발행 후 권위는 `docs/harness/seed.yaml`로 넘어갑니다 (`docs/rules/artifact_roles_contract.md` §Handoff).
- 절차: `.omp/skills/harness-friction/SKILL.md` 1~7단계.

## 한 줄 요약

직전 감사 기준선 `omp 18.22.0`(2026-11-17) 이후 `18.22.1`부터 `19.5.1`(2026-12-11)까지 릴리스 **23개(전수 수집 23 / 읽은 수 23, 큐레이션 불릿 2,474개)** 를 하네스와 대조해 **충돌 4건(C1~C4), 드리프트 7건(D1~D7), 확인 필요 6건(U1~U6)** 을 찾았습니다. 메이저 버전이 바뀐 구간이라 게이트의 전제가 세 군데서 무너졌습니다. `v19.5.0`이 기본 edit 모드를 `sloppy`로 바꾸면서 `edit` 호출이 read-before-edit 게이트와 쓰기 추적을 통째로 지나치고(C1, 이 세션에서 실측), `v19.4.0`이 `task.maxRecursionDepth` 기본값을 1로 내려 reviewer가 Pass 2/3를 스폰하지 못하며(C2), `v19.1.0`이 `xd://` 디바이스를 bash 도구 명령으로 바꿔 `ast_edit` 경로의 게이트·추적이 사문화됐습니다(C3, 실측).

이 호스트는 `18.22.0`에서 `19.5.1`로 2026-12-12에 바로 올라왔습니다(세션 기록의 `runtime.version` 첫 등장일 기준). 그래서 아래 충돌은 아직 실사용에서 드러나지 않았고, 이 감사가 첫 관측입니다.

---

## 배경 및 버전 기준선

1. **직전 마찰 감사 기준선**: `omp 18.22.0` (`docs/handoff/handoff_2026-11-17_omp-18-22-0-friction-audit.md`). 그 분할안 가운데 C1·C2(네이티브 커밋)는 #139로 닫혔고(`commit.enabled: false`, `.omp/config.yml`), C3(`;` 목록)은 #150으로 분리돼 **OPEN**, #110도 **OPEN**입니다. ④(감사 도구 기준 갱신: `KNOWN_PROVIDERS`·`harness-surface.md`)는 이슈가 만들어지지 않았고 코드도 그대로입니다(2026-12-12 `gh issue list`, `friction.mjs:204-218`).
2. **현재 워크스테이션 설치 버전**: `omp 19.5.1` (2026-12-11 발행, 이 구간의 마지막 릴리스).
3. **구간 수집**: `node .omp/skills/harness-friction/scripts/friction.mjs releases --out …` → `구간 18.22.0 → 19.5.1: 릴리스 23개 / 읽은 수 23개`. 큐레이션 절(`## @oh-my-pi/<pkg>` 아래 Added/Changed/Fixed/Removed/Breaking)만 읽었고 `What's Changed`·`New Contributors`는 뺐습니다. 7묶음으로 나눠 `scout` 에이전트가 읽고 묶음별 읽은 수를 보고했습니다. 릴리스별 불릿 수는 메인 세션이 `awk`로 센 값(`^- ` 줄)을 기준으로 삼습니다: `v18.22.1` 113 · `v18.22.2` 71 · `v19.0.0` 116 · `v19.0.1` 44 · `v19.1.0` 153 · `v19.1.1` 109 · `v19.2.0` 150 · `v19.2.1` 49 · `v19.3.0` 258 · `v19.4.0` 166 · `v19.4.1` 190 · `v19.4.2` 202 · `v19.4.3` 84 · `v19.4.4` 90 · `v19.4.5` 69 · `v19.4.6` 28 · `v19.4.7` 51 · `v19.4.8` 90 · `v19.4.9` 126 · `v19.4.10` 160 · `v19.4.11` 16 · `v19.5.0` 73 · `v19.5.1` 66, 합 2,474입니다. scout 보고의 합은 2,476으로, `v18.22.1`(114)과 `v19.1.0`(154)을 손으로 세며 1씩 더 센 차이입니다. 읽은 릴리스 수는 23으로 일치합니다.
4. **모델 참조 생존 검사**: `friction.mjs models --releases-json …` → **지적 1건**. `RULE-MODEL` `.omp/rules/harness-agent_routing.md:42`의 `openai-codex/gpt-5.6-sol`이 `openai-codex` 카탈로그에 없습니다(구간 릴리스 노트에 제거 언급 없음). 이 줄은 평가 기간 4인 패널을 적은 이력 문장이라 D4로 분류합니다. 고정값 `anthropic/claude-opus-5-5`(`.omp/agents/adversary-opus.md:4`)와 롤 참조는 모두 해석됩니다. 카탈로그는 모델 85개, 프로바이더 `anthropic, local, openai-codex, web, xai-oauth`입니다.
5. **호스트 설정(참고 — 리포 산출물이 아닙니다)**: `task.agentModelOverrides.code-reviewer` = `openai-codex/gpt-5.6-sol:xhigh`(`~/.omp/agent/config.yml:90`)가 카탈로그에 없는 모델을 가리키고, `modelRoles.vision` = `google-antigravity/gemini-3.8-flash:high`는 `v19.3.0`에서 제거된 프로바이더입니다. 현재 `openai-codex` 카탈로그는 `gpt-5.6-luna`·`gpt-6-*`·`gpt-6.1-*`·`gpt-6.2-*`·`gpt-6.3-astra` 9개입니다.
6. **스킬 점검**: `skill-tune.mjs check` 머리말이 예약 이름 기준 `18.22.0` ≠ 설치 `19.5.1`을 알렸으므로 `refresh-reserved`를 먼저 돌렸습니다. `reserved-names.json`의 변화는 빌트인 `fast` 제거와 `perf`·`sampling`·`schedule`·`secrets`·`temperature`·`top_k`, CLI 하위 명령 `cd`·`debug`·`mv`·`render-system`·`secrets`·`size-bench`·`spot`·`wm-bench` 추가입니다. 재점검 결과는 스킬 17개·지적 17건으로 갱신 전과 같고, 새 예약 이름과 겹치는 하네스 스킬은 없습니다(`NAME-RESERVED`는 기존 `init` 1건).

구간의 주요 변경 축: 기본 edit 모드 `sloppy`(`19.5.0`), 서브에이전트 중첩 기본 금지(`19.4.0`), `xd://` 디바이스의 bash 도구 명령 전환과 `help://`(`19.1.0`), bash 입력 `cwd`(`19.3.0`)·`async`(`19.4.10`) 제거, `artifact://` → `local://N.log`(`19.0.0`), `git://` 스킴과 `read`의 `rev`(`19.5.1`), 외부 에이전트 사용자 설정 자동 상속 중단과 `google-antigravity` 제거(`19.3.0`), 같은 메시지 도구 호출의 병렬 시작(`19.4.2`), 유휴 압축 기본 켜짐(`19.5.0`).

---

## 1. 충돌 (C1~C4) — 게이트 오작동·우회, 에이전트·CLI 깨짐

### C1. [높음] `v19.5.0` 기본 edit 모드 `sloppy` — `edit` 호출이 read-before-edit 게이트와 쓰기 추적을 전부 지나침
- **업스트림**: pi-coding-agent Changed "The default edit mode is now `sloppy`. Start edits with `@@:open path`; pair `@@:find` with `@@:rep` … or use `@@:before` and `@@:after` to insert text." ([v19.5.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.5.0)). 이 호스트의 `omp config list`는 `edit.mode = sloppy (apply_patch|hashline|patch|replace|sloppy|magic|none)`입니다.
- **하네스**: `.omp/extensions/harness/gates/read-path.mjs:646-673`(`editTargets`가 `input.path`·`input.paths`와 hashline 헤더만 읽음), `:386`(`SEARCH_ANCHOR_HEADER = /^\[([^\]]+)#[0-9A-Fa-f]{4,}\]\s*$/`), `:393`·`:670`(`headerPaths(input.input)`). `.omp/extensions/harness/index.ts:596-606`(pre-edit: cross-repo ① → `context-gate`), `:688-720`(`mutationRoute` → write-tracker·backpressure-invalidator·breadcrumb·mermaid-check).
- **실측**(2026-12-12, omp 19.5.1, 이 세션):
  - `mutationCallTargets('edit', { input: '@@:open src/a.ts\n@@:find\n…' }, '/r')` → `[]`. 같은 함수가 hashline 입력(`[src/a.ts#1A2B]`)에는 `["/r/src/a.ts"]`를 돌려줍니다.
  - 한 번도 `read`하지 않은 임시 파일(`/tmp/…/probe-target.txt`)에 `edit` 도구로 `@@:open` 편집을 보내자 차단 없이 적용됐습니다. 같은 파일에 `write` 도구를 보내자 `HARNESS BLOCK: You must read '…' before editing it.`로 막혔습니다. 확장은 살아 있고, 차이는 입력 형태뿐입니다.
  - 편집 뒤 `.omp/harness-state/session-log.jsonl`은 갱신되지 않았습니다(마지막 줄 2026-11-28). `18.22.0` 시절에는 같은 종류의 `/tmp` 편집이 `{"kind":"edit",…}`로 기록돼 있습니다.
- **증상**:
  1. `edit` 도구로 하는 모든 편집에서 read-before-edit가 발동하지 않습니다.
  2. cross-repo 가드 ①(다른 리포 파일 편집 전 그 리포 discipline 파일 읽기)이 `edit`에서 발동하지 않습니다.
  3. backpressure-invalidator가 불리지 않아, 검증 PASS 뒤 `edit`로 코드를 고쳐도 PASS가 유효한 채 남습니다. 커밋 게이트가 낡은 PASS로 통과할 수 있습니다.
  4. breadcrumb의 편집 기록과 `.md` 편집의 mermaid 검사가 빠집니다.
- **해결 방향**: `editTargets`가 `@@:open <path>` 헤더를 읽도록 하고(`tests/read-path.test.mjs`에 케이스 추가), `tool_result` 쪽은 결과 `details.path`를 우선 근거로 삼습니다 — 실측한 `edit` 결과 `details`는 `{diff, firstChangedLine, op, path, oldText, newText}`입니다. 여러 파일을 한 호출로 고칠 때 `details`가 어떤 모양인지는 재지 않았습니다. 수정 전 임시 완화로 `.omp/config.yml`에 `edit.mode: hashline`을 둘 수 있지만 이 파일은 `scripts/harness-sync.sh` 화이트리스트에 없어 소비 리포로 가지 않습니다.

### C2. [높음] `v19.4.0` `task.maxRecursionDepth` 기본값 1 — reviewer가 Pass 2/3를 스폰하지 못함
- **업스트림**: pi-coding-agent Breaking "Subagents no longer start their own subagents by default because `task.maxRecursionDepth` now defaults to `1`. To allow nesting again, set it to `2` or higher, or to `-1` for no limit." ([v19.4.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.4.0)). `omp://tools/task.md:206` "`1` lets the top-level session spawn subagents that cannot spawn their own … `runSubprocess(...)` strips child `task` access at max depth."
- **하네스**: `.omp/agents/reviewer.md:5`(`spawns: adversary, adversary-opus, code-reviewer`), `:22`("`task.maxRecursionDepth`, default 2"), `:20-33`(Pass 0: `task` 도구가 없으면 리뷰를 수행하지 않고 반환), `.omp/rules/harness-agent_routing.md:32`("OMP의 재귀 캡(`task.maxRecursionDepth`, 기본 2)"), `AGENTS.md:149`("the reviewer nest-spawns Pass 2/3 via its `spawns:` frontmatter").
- **실측**: `omp config get task.maxRecursionDepth` → `1`. 리포의 `.omp/config.yml`에는 이 키가 없습니다. `docs/reviews/`의 마지막 리뷰는 `review-2026-11-24-145542`로 `18.22.0` 시절입니다. 19.x에서 reviewer를 실제로 스폰해 보지는 않았습니다.
- **증상**: depth 0 세션이 띄운 reviewer(depth 1)는 `task` 도구 없이 기동하므로 Pass 0에서 "no task tool: review NOT performed"로 돌아옵니다 `[INFERENCE — 설정값과 omp 문서에 근거, 스폰 실측 없음]`. 진입점 (2)"depth 1 세션이 프로토콜을 직접 수행"도 같은 이유로 성립하지 않습니다. 이종 증거 사이드카를 만들 수 없으므로 high/critical 커밋은 review-gate에서 막히고, 남는 길은 audited override뿐입니다.
- **해결 방향(결정 필요)**: (A) `.omp/config.yml`에 `task.maxRecursionDepth: 2`를 두고, 소비 리포를 위해 `harness-version-check`에 선택 커밋 프로브(`gates/harness-version-check.mjs:421-428`)와 같은 방식의 세션 경고를 더합니다 — 기존 토폴로지가 그대로 복원되지만 리포마다 설정이 필요합니다. (B) 프로토콜을 depth 0 세션이 패널 2인과 code-reviewer를 직접 스폰하는 형태로 다시 씁니다 — 설정 의존이 없어지지만 `reviewer.md`·`harness-agent_routing.md`·`harness-adversarial_review.md`·`AGENTS.md`와 gh-loop 워커 절차를 함께 고쳐야 합니다. 보수적인 순서는 A를 먼저 적용하고 B를 별도 사이클로 검토하는 것입니다.

### C3. [높음] `v19.1.0` `xd://` 디바이스 → bash 도구 명령 — `ast_edit`·`resolve` 경로의 게이트와 추적이 사문화
- **업스트림**: pi-coding-agent Breaking "Replaced `xd://` tool devices with tool commands: rarely-used tools now run as bash commands (`<tool> --help`, `<tool> <args>`) while `bash` is active and are ordinary tools otherwise" / "Staged previews, plan submission and Auto-QA reports now use the `resolve`, `reject`, `propose` and `report_issue` commands, and tool doc topics moved from `xd://<tool>/<topic>` to `help://<tool>/<topic>`" ([v19.1.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.1.0)). `v19.1.1` "tool-only command lines"가 이 경로를 정식화했습니다.
- **하네스**: `.omp/extensions/harness/index.ts:8,22-23,63`(주석: `ast_edit`는 `write`로 도착), `:688-701`(`mutationRoute`의 `read-anchors`·`preview`·`apply`·`device`), `.omp/extensions/harness/gates/read-path.mjs:346-366`(`xdevEnvelope`), `:421`(`deviceArgPaths`), `:688`(`AST_EDIT_DEVICE = /^xd:\/{1,2}ast_edit$/i`), `:701-707`, `.omp/rules/harness-harness_integration_contract.md:70,72`.
- **실측**(2026-12-12, 이 세션): 읽지 않은 임시 파일 `/tmp/…/probe.ts`에 `bash`로 `ast_edit --ops '{…}' --paths …`를 실행해 스테이징하고 `resolve "<reason>"`로 적용했습니다. 차단은 없었고 `session-log.jsonl`도 갱신되지 않았습니다. 정보는 `bash` `tool_result`의 `details.toolCommands[]`에 실립니다 — `{tool:"ast_edit", mode, exitCode, args:{ops, paths}, tier:"write", inner:{files, applied:false, …}}`와 `{tool:"resolve", args:{reason}, inner:{action:"apply", sourceToolName:"ast_edit", sourceResultDetails:{applied:true, files:[…]}}}`. 하네스에는 `toolCommands`를 읽는 줄이 없습니다(`grep` 0건).
- **증상**: `ast_edit`로 하는 구조적 편집에서 read-before-edit, write-tracker, backpressure-invalidator, breadcrumb, mermaid-check가 모두 빠집니다. bash 안의 `ast_grep`·`grep` 명령이 낸 앵커도 read-log에 들어가지 않습니다. `write` 결과의 `details.xdev` 봉투를 다루는 코드와 테스트(`xdev-dispatch`)는 더 도달하지 않습니다. #21(xd:// MCP 디스패치의 mcp-gate 재배선)은 전제가 바뀌었습니다.
- **해결 방향**: `bash` 분기에서 `tool_call`의 `command` 선두 토큰이 `ast_edit`일 때 `--paths`를 pre-gate하는 방법과, `tool_result`의 `details.toolCommands[]`에서 `resolve`의 `inner.sourceResultDetails.files`를 꺼내 기존 `apply` 경로로 흘리는 방법이 있습니다. 후자는 omp가 구조화해 주는 값이라 명령 문자열 파싱보다 안전하지만 사후 추적만 됩니다. pre-gate까지 하려면 전자가 필요하고, `v19.1.0`이 확장 `tool_call`·`tool_result`에 더한 `parentToolCallId`로 중첩 이벤트가 따로 오는지는 재지 않았습니다(U6).

### C4. [낮음] 내부 URL 스킴 allowlist가 19.x 레지스트리와 어긋남 — `help`·`git`·`session` 누락, `xd`·`artifact` 잔존
- **업스트림**: `v19.0.0` Breaking "Replaced artifact://N links with readable, listable, and completable local://N.log files", `v19.1.0` "`xd://<tool>/<topic>` to `help://<tool>/<topic>`", `v19.5.1` "Inspect repositories with `git://status`, `git://log`, and `git://` diff ranges … Use `read` with `rev` to inspect files or directories at a Git revision" ([#22495](https://github.com/can1357/oh-my-pi/pull/22495)), `v19.4.10` "`git://` reads and completions … use the session's active child checkout" ([#22318](https://github.com/can1357/oh-my-pi/pull/22318)).
- **하네스**: `.omp/extensions/harness/gates/read-path.mjs:291-293`("The 21 schemes omp's router registers (v18.22.0 …)", `INTERNAL_SCHEMES` = `xd|local|memory|artifact|agent|history|mcp|skill|rule|omp|issue|pr|mr|ssh|proc|conflict|attachment|cfg|security|vault|out`), `:310`(`URI_SCHEME_PREFIX`).
- **실측**(`readTarget`, cwd `/r`, `details` 없이): `help://read/sources` → `/r/help:/read/sources`, `git://status` → `/r/git:/status`, `git://diff/HEAD~1..HEAD` → `/r/git:/diff/HEAD~1..HEAD`, `session://abc` → `/r/session:/abc`. `local://3.log`·`local://3.log:raw:5-9`·`history://A?budget=4000`은 정상(`""`)입니다. `mutationCallTargets('write', {path:'git://x'})` → `["/r/git:/x"]`.
- **증상**: 세 스킴의 읽기가 read-log에 phantom 경로로 들어갑니다. 주석(`:302`)이 "annoying but safe"로 분류한 실패 클래스이고 차단이나 우회는 생기지 않습니다. `a.md;b.md`가 분해되지 않는 것(#150)도 그대로입니다(`/r/a.md;b.md`).
- **해결 방향**: `help`·`git`·`session`을 더하고 `xd`·`artifact`는 구 세션 호환으로 남길지 정합니다. 19.x 라우터의 스킴 목록 정본은 `help://read/urls`이며, 미러 기준 버전 주석을 함께 고칩니다(D5).

---

## 2. 드리프트 (D1~D7) — 문서·주석·실측 서술이 더는 사실이 아님

| ID | 심각도 | 대상(`파일:줄`) | 현재 서술 | 업스트림 변경(릴리스·링크) | 정정 방향 |
|---|---|---|---|---|---|
| **D1** | 중간 | `.omp/extensions/harness/index.ts:236,239,552,554,578,656`, `.omp/rules/harness-harness_integration_contract.md:20,113`, `.omp/extensions/harness/tests/async-bash-wiring.test.mjs:3-4` | bash 입력 `cwd`·`async`를 판정에 넣는다 / 백그라운드 시작은 `async: true` 또는 `bash.autoBackground`이고 `bash.autoBackground.thresholdMs`를 올리라고 처방 | [v19.3.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.3.0) "The `bash` tool and eval `sh` helper no longer accept `cwd`"; [v19.4.10](https://github.com/can1357/oh-my-pi/releases/tag/v19.4.10) "The Bash tool no longer accepts `async`. Use `cmd &` … Bash and eval now share a 60-second foreground window, and `async.enabled`, `bash.autoBackground.*`, and `eval.autoBackground.*` have been removed" ([#22315](https://github.com/can1357/oh-my-pi/pull/22315)). **실측**: 60초 창을 넘긴 명령(`sleep 66`)의 결과는 여전히 `details.async = {state:"running", jobId, type:"bash"}`이므로 #40 가드(`index.ts:651`)는 유효합니다. `sleep 3 &`의 결과는 `details.backgroundJobs[{id, pid, label, observeOnly, streams}]`이고 `async`가 없습니다. `classifyVerification('node --test a.test.mjs &')`는 `passReliable: false`라 거짓 PASS는 기록되지 않습니다. 실패 종료는 `isError: true` + `details.exitCode`로 옵니다 | `input.cwd`·`input.async` 분기를 지우고 계약 문서의 처방을 "60초 전경 창, `cmd &`, `details.backgroundJobs`"로 다시 씁니다. `&` 잡의 breadcrumb `PENDING` 표기를 더할지는 선택입니다. |
| **D2** | 낮음 | `AGENTS.md:17,70`, `.omp/skills/bootstrap/SKILL.md:41,45`, `claudedocs/CLAUDEKR.md`(미러) | OMP가 `~/.claude/skills`의 OMC 스킬을 Claude 사용자 레벨 소스로 발견한다(2026-10-20 실측) | [v19.3.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.3.0) Breaking "omp no longer imports other agents' user configuration automatically. The first launch offers to migrate previously inherited settings to `~/.omp/agent`. Project discovery is limited to supported MCP servers, skills, commands, and `.claude/CLAUDE.md`". **실측**: `omp skill list --json`의 출처는 `agents:user` 65 · `native:project` 17 · `native:user` 2이고 Claude 출처가 없습니다. `skill-tune check`도 `~/.claude/skills/*` 사본 10건을 "로드 목록에 없음"으로 냅니다 | "19.3.0부터 사용자 레벨 외부 설정은 자동 상속되지 않고 첫 실행 때 `~/.omp/agent`로 이주를 제안한다"로 고치고 bootstrap의 OMC 안내를 맞춥니다. `AGENTS.md`를 고치면 `claudedocs/CLAUDEKR.md`를 같은 PR에서 갱신합니다. |
| **D3** | 낮음 | `.omp/skills/bootstrap/SKILL.md:112` | `omp -p --no-session --no-rules --no-skills --no-extensions "Does your system prompt contain 'Fragments when clearer'? YES/NO"` → NO로 페르소나 교체를 확인 | [v19.4.9](https://github.com/can1357/oh-my-pi/releases/tag/v19.4.9) "Print mode (`-p`, `--mode json`) omits TUI color and LaTeX guidance and the personality section from the system prompt" ([#21969](https://github.com/can1357/oh-my-pi/pull/21969)); `v19.4.10` `omp render-system` 추가([#22184](https://github.com/can1357/oh-my-pi/pull/22184)). `omp render-system --help`: "`-p` … no TUI rendering notes, no personality" | 프로브가 설정과 무관하게 NO를 내므로 `omp render-system --no-project --no-skills --no-rules \| grep -c 'Fragments when clearer'`(모델 호출 없음)로 바꿉니다. |
| **D4** | 낮음 | `.omp/rules/harness-agent_routing.md:42` | `v18.18.4`가 `google-antigravity`를 중지 / 재검토 트리거 "업스트림이 Antigravity 중지를 풀거나" / 이력에 `adversary-sol`=`openai-codex/gpt-5.6-sol` | [v19.1.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.1.0) "Removed the built-in Gemini CLI OAuth provider (`google-gemini-cli`)"; [v19.3.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.3.0) "Removed the paused Google Antigravity provider (`google-antigravity`) and the Gemini CLI Cloud Code Assist transport"; `v19.4.10` "Added the `google-ai-ultra` provider" ([#22493](https://github.com/can1357/oh-my-pi/pull/22493)). `openai-codex/gpt-5.6-sol`은 카탈로그에 없습니다(생존 검사 지적, 원인 릴리스 미확인) | 이력 문장에 "19.3.0에서 프로바이더 자체가 제거됨, 재검토 트리거는 `google-ai-ultra`·`antigravity-cli` 같은 다른 gemini 경로"를 덧붙이고, `gpt-5.6-sol`에는 "카탈로그에서 빠진 이력 값"이라고 표시합니다. #110에 합칩니다. |
| **D5** | 낮음 | `.omp/rules/harness-harness_integration_contract.md:62,87,88`, `.omp/extensions/harness/gates/read-path.mjs:19-30,291,603` | 셀렉터 정본 `xd://read/sources`, "Last mirrored against omp 18.22.0", hashline이 모델 대면 정본, eval `commit`은 통과한 훅의 경고를 버린다(18.22.0 실측) | `v19.1.0` 정본 주소가 `help://read/sources`·`help://read/urls`로 이동; `v19.4.9` "The `read` tool translates foreign range and `raw` arguments … into inline `path` selectors"; `v19.5.0` 기본 `sloppy`; `v18.22.1` "The eval `commit` helper now runs configured Git hooks …", `v18.22.2` 훅 stdout 전달([#19449](https://github.com/can1357/oh-my-pi/issues/19449)), `v19.4.0` "runs hooks the same way `git commit -m` does" ([#21065](https://github.com/can1357/oh-my-pi/issues/21065)) | 정본 주소와 미러 기준 버전을 고치고 `tests/read-selector-oracle`을 19.5.1에 다시 맞춥니다(C4와 같은 사이클). `:62`의 eval `commit` 서술은 이 리포가 `commit.enabled: false`라 동작 영향은 없고, 다시 켤 때 재측정이 필요하다는 주석만 답니다. |
| **D6** | 낮음 | `.omp/rules/harness-session_persistence.md:30`, `.omp/agents/reviewer.md:76,139` | "Compaction rarely happens" / `wait` 블로킹·`write agent://` 재개의 실측 괄호, "정상 실행은 startup `model_change` 2개" | [v19.5.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.5.0) "Idle compaction (`compaction.idleEnabled`) is now on by default. After the prompt cache goes cold, sessions over 200K tokens compact before the next prompt"(호스트 값 `true`); `v19.0.0` "Fixed blocked agents and waits …"; `v19.1.1`·`v19.2.0` 재시도·폴백 메타데이터가 세션 로그에 추가; `v19.5.0` reasoning-only 거부 시 폴백·저effort 재시도 | 압축 서술은 "유휴 압축이 기본 켜짐, 200K 초과 세션은 캐시가 식으면 압축된다"로 고칩니다. reviewer의 실측 괄호는 19.x에서 리뷰를 한 번 돌린 뒤 실제 레코드로 다시 적습니다(C2 해결 뒤 가능). |
| **D7** | 낮음 | `.omp/skills/harness-friction/scripts/friction.mjs:198,204-218`, `.omp/skills/harness-friction/references/harness-surface.md:7,8,9,10,12` | 프로바이더 바닥 목록(18.18.6 기준), 콜론 뒤는 thinking 레벨, 축 문서의 `xd://` 디바이스 쓰기·bash 입력 `cwd`·`async`·롤 11종 | **실측**: `omp://providers.md`(19.5.1) 표 id 93개 중 목록에 없는 것은 `arkanecloud`·`bifrost`·`chutes`·`coralbricks-subscription`·`kiro`·`liquid`·`minimax-cn`·`modal`·`nace`·`refuseless`·`verda` 11개입니다. [v19.4.2](https://github.com/can1357/oh-my-pi/releases/tag/v19.4.2) "All three accept service-tier suffixes such as `opus:fast` alongside thinking levels"; `v19.3.0` 롤 `memory`, `v19.4.0` 롤 `judge` 언급 | 지난 감사 ④가 이월된 항목입니다. 목록과 기준 주석을 갱신하고 `stripLevel`에 `:fast`·`:std`를 더하며, 축 문서에 `details.toolCommands`·`details.backgroundJobs`·`@@:open`·`help://`·`git://`·`read`의 `rev`·`task.maxRecursionDepth`·`omp render-system`을 넣습니다. 다음 감사의 재현율이 이 문서에 달려 있습니다. |

---

## 3. 확인 필요 (U1~U6) — 릴리스 노트와 이 세션의 실측만으로 닫지 못한 것

- **U1. verifier와 서브에이전트 전체 스위트 금지 지시** — [v19.3.0](https://github.com/can1357/oh-my-pi/releases/tag/v19.3.0) "Updated task prompt to forbid full builds or test suites mid‑flight and allow quick scoped checks" / "Subagents may now run quick checks on their own files; only full builds and whole test suites wait for the parent agent." `.omp/agents/verifier.md:29,63`은 `npm test`·`npm run build` 실행을 지시합니다. verifier가 전체 스위트를 건너뛰거나 축소하면 "verdict 없이는 완료 선언 금지" 계약의 근거가 약해집니다. 19.x에서 verifier를 스폰해 실제로 무엇을 돌리는지 봐야 닫힙니다.
- **U2. 같은 메시지의 병렬 도구 호출** — [v19.4.2](https://github.com/can1357/oh-my-pi/releases/tag/v19.4.2) pi-agent-core Breaking "Tool calls in the same assistant message now start concurrently … `ctx.toolCall.earlierSettled(matches)`" / "Calls that depend on earlier work still wait for it". 한 메시지에 검증 명령과 `git commit`이 함께 오면 pre-commit 훅이 backpressure 기록(`index.ts:661`)보다 먼저 돌 수 있는지, `read`와 `edit`가 함께 올 때 `tool_call`의 context-gate가 read-tracker 기록보다 먼저 도는지는 재지 않았습니다. bash끼리 직렬화되는지가 관건입니다.
- **U3. `read`의 `rev` 입력** — `v19.5.1`. `readTarget({path:'a.md', rev:'HEAD~1'}, undefined, '/r')` → `/r/a.md`입니다. 결과 `details`가 rev 읽기를 구분하지 않으면 작업 트리 파일을 읽지 않고도 read-log에 "읽음"이 남아 context-gate가 거짓 통과합니다. `details` 표본을 얻지 못했습니다.
- **U4. `.envrc`·`.env` 자동 로딩** — `v19.3.0` "Bash can now load approved `.envrc` files and opt-in `.env` files without requiring `direnv`". 게이트는 `event.input.env`만 보므로(`index.ts:541-544`), 셸에 주입된 `GIT_DIR`·`GIT_WORK_TREE`·`CDPATH`는 커밋 대상 귀속과 cross-repo 판정에 반영되지 않습니다. #156(호출 간 `CDPATH`)과 같은 축의 잔존면입니다.
- **U5. 헤드리스 `omp -p`의 종료 의미** — `v19.3.0` "Print mode … now waits for the run's background jobs and continues the session with their results before exiting … set `async.printWake: false`" ([#20971](https://github.com/can1357/oh-my-pi/issues/20971)), `v19.5.1` "`-p --wait-async`" ([#22422](https://github.com/can1357/oh-my-pi/issues/22422)), `v19.4.10` 비대화형 세션은 외부 자식을 정리하지 않음. 하네스의 헤드리스 경로(`gates/cross-repo.mjs:90`, `.omp/rules/harness-harness_integration_contract.md:80`, `.omp/skills/harness-check/SKILL.md:153`)가 지연되거나 잡을 남기는지 재지 않았습니다.
- **U6. bash 도구 명령의 중첩 이벤트** — `v19.1.0` "Added `parentToolCallId` to extension `tool_call` and `tool_result` events". bash 안에서 실행된 `ast_edit`가 확장에 별도 `tool_call`(toolName `ast_edit`)로도 오는지는 `HARNESS_DEBUG` 로그로 확인해야 합니다. 온다면 C3의 pre-gate를 명령 파싱 없이 붙일 수 있습니다.

2026-11-17의 U2~U4(bash 리다이렉트의 내부 URL 쓰기, `apply_patch` 와이어 별칭, 세션 중 확장 교체)는 이 구간에서 `xd://` 자체가 사라져 U2·U3의 전제가 바뀌었고, U4는 새 근거가 없어 그대로 열려 있습니다.

---

## 4. 주목 — 조치 없이 알아둘 것 (요약)

| 릴리스 | 변경 | 하네스 쪽 판단 |
|---|---|---|
| `v19.2.0` | 확장 UI 렌더링이 호스트 `pi-tui`로 이전, `ctx.ui.setEditorComponent` 제거, 패키지 루트의 pi-tui 재수출 제거 | 하네스 확장은 `ctx.ui.notify`만 쓰고 pi-tui를 import하지 않습니다(`index.ts:46-54`). 이 세션에서 `write` 차단과 read-log 갱신이 동작했으므로 19.5.1에서 확장은 로드됩니다. |
| `v19.2.0`, `v19.4.11` | `--no-tools` 의미 변경, `disabledExtensions`가 전역 목록에 더해짐([#22389](https://github.com/can1357/oh-my-pi/pull/22389)) | 하네스는 `--no-tools`를 쓰지 않습니다. 전역에서 하네스 확장을 끈 호스트는 프로젝트에서 `enabledExtensions`로 되살려야 합니다. |
| `v19.3.0` | bash 알림 문구가 대괄호 형식(`[exit code 3]`, `[backgrounded as …]`)으로 변경, `bash.gitGuard`가 rebase·merge·amend·clean까지 확대 | 게이트는 `details`만 읽어 영향이 없습니다. `destructive-guard`와 겹치는 영역에서 어느 쪽 메시지가 먼저 나오는지는 재지 않았습니다. |
| `v19.3.0`, `v19.4.1` | SQLite 자격 증명 암호화(`auth.encrypt`), `omp gc`의 `tool_approvals` | `skill-tune check`가 오늘 `agent.db`의 `command_usage`를 정상으로 읽었습니다(`/skill:` 호출 수 출력). |
| `v19.4.0` | 프롬프트 템플릿이 Jinja 부분집합으로 교체, `undefined` 렌더는 throw | 하네스는 시스템 프롬프트 오버라이드와 명령 템플릿을 쓰지 않습니다(grep 0건). |
| `v19.4.0` | CLI 프롬프트가 `/skill:<name>`으로 시작하면 스킬을 실행([#16506](https://github.com/can1357/oh-my-pi/issues/16506)) | `omp -p "/skill:harness-check"`처럼 비대화식 기동이 가능해졌습니다. 조치는 없습니다. |
| `v19.4.1` | `toolInterceptor.enabled`·`rules`([#19642](https://github.com/can1357/oh-my-pi/issues/19642)), `task` 결과의 `model`·`fallback` 속성([#16017](https://github.com/can1357/oh-my-pi/issues/16017)) | 호스트 값 `toolInterceptor.enabled = false`입니다. `task` 결과의 `model`은 reviewer의 `model_change` 실측을 보조할 수 있지만 규칙은 트랜스크립트만 인정합니다. |
| `v19.4.7` | 에이전트 frontmatter `skills` allowlist([#21665](https://github.com/can1357/oh-my-pi/issues/21665)), `v19.4.9` `mcp:`([#8599](https://github.com/can1357/oh-my-pi/issues/8599)), `v19.4.3` `memory: false`([#19785](https://github.com/can1357/oh-my-pi/issues/19785)) | 리뷰·검증 에이전트의 컨텍스트를 줄이는 선택지가 생겼습니다. 현재 frontmatter에는 없습니다. |
| `v19.4.7`, `v19.4.8` | 답 없이 멈춘 서브에이전트가 실패로 보고([#22001](https://github.com/can1357/oh-my-pi/pull/22001)), 최종 `yield`가 같은 메시지의 write를 취소하지 않음([#21685](https://github.com/can1357/oh-my-pi/pull/21685)), 보고가 todo 알림 줄로 덮이던 문제 수정([#21945](https://github.com/can1357/oh-my-pi/pull/21945)) | #53(reviewer 조기 yield)과 verdict 유실 계열에 유리한 수정입니다. C2가 풀린 뒤 #53을 다시 재볼 근거가 됩니다. |
| `v19.4.9` | 서브에이전트가 결과를 즉시 돌려주고 실행 중인 백그라운드 bash 잡을 부모에게 넘김(`task.pendingJobs`, 호스트 값 `handoff`) | verifier가 백그라운드로 돌린 테스트는 verdict 시점에 끝나지 않았을 수 있습니다. U1과 함께 봅니다. |
| `v19.5.0` | Anthropic 구독 응답이 서버 일시정지·출력 한도에서 자동으로 이어지지 않고 부분 응답을 반환 | 긴 리뷰 출력이 `## Verdict` 없이 잘려 "미완료" 멤버가 늘 수 있습니다. |
| `v19.0.1` | WSL2에서 세션 저장이 멈추던 문제 수정 — `FileLock`이 사이드카 파일 잠금으로 변경, 구버전과 잠금이 서로 보이지 않음([#19704](https://github.com/can1357/oh-my-pi/pull/19704)) | 이 호스트가 WSL2입니다. 업그레이드 뒤 남아 있는 18.x 세션(Orca 워커 포함)은 재시작해야 합니다. |
| `v19.4.4` | `auth disabled from="<instant>"` 규칙이 실행 중 세션에도 적용, Yolo-Auto·Inception 종료 일정 | 고정 모델은 `anthropic` 하나라 걸리지 않지만 프로바이더가 세션 중에 꺼질 수 있다는 선례입니다. |

---

## 5. 이전 감사·열린 이슈와의 관계

| 이전 항목 | 상태 | 이번 구간에서 달라진 것 |
|---|---|---|
| #150 `read` 목록 읽기(`a.md;b.md`) | OPEN | 재측정 결과 그대로입니다(`/r/a.md;b.md`). C4와 같은 파일이라 한 사이클로 묶을 수 있습니다. |
| #110 서브에이전트 계약·문서 정합 | OPEN | D4가 같은 줄(`harness-agent_routing.md:42`)에 더해지고, C2로 `:32`의 토폴로지 서술이 바뀝니다. |
| #21 xd:// MCP 디스패치의 mcp-gate 재배선 | OPEN | `xd://`가 사라졌습니다(C3). MCP 도구가 bash 명령으로 실행될 때의 형태로 다시 정의해야 합니다. |
| #45 named service 결과의 PASS 라우팅 | OPEN | `v19.4.10`에서 서비스·백그라운드 수명 의미가 바뀌었고 `details.async`는 60초 창 이관에만 남았습니다(D1). |
| #53 reviewer 조기 yield | OPEN | `v19.0.0`·`v19.4.7`·`v19.4.8` 수정이 원인 계열을 건드렸습니다. C2 해결 뒤 재측정 대상입니다. |
| #142 권장 모델 롤 경고 | OPEN | 호스트의 `code-reviewer` 오버라이드와 `vision` 롤이 없는 모델을 가리키는 것이 이 이슈가 잡으려는 사례입니다. |
| #139 선택 커밋 끄기 | CLOSED | `commit.enabled = false`가 유지됩니다. 업스트림은 eval `commit`의 훅 실행을 `git commit`과 맞췄습니다(D5). |
| 2026-11-17 사이클 ④ (감사 도구 기준) | 미생성 | D7로 이월됩니다. |

---

## 6. 수용 기준 후보

- [ ] **AC1 (사이클 ① — sloppy edit 게이트 복구)**: 읽지 않은 파일에 `@@:open` 형식 `edit`을 보내면 `HARNESS BLOCK: You must read …`로 막히고, 읽은 뒤의 편집은 `session-log.jsonl`에 `kind: "edit"`로 기록되며, `node --test .omp/extensions/harness/tests/read-path.test.mjs`가 통과한다.
- [ ] **AC2 (사이클 ② — reviewer 토폴로지 결정)**: 사용자가 C2의 A/B 중 하나를 고르고, 고른 방식에서 depth 0 세션이 시작한 리뷰 1회가 패널 2인과 code-reviewer 결과를 담은 사이드카(`docs/reviews/review-<ts>.json`)를 남긴다.
- [ ] **AC3 (사이클 ③ — bash 도구 명령 경로)**: 읽지 않은 파일을 대상으로 한 `ast_edit` + `resolve`가 막히거나(pre-gate), 적용 뒤 write-tracker·backpressure-invalidator에 기록되고, 도달하지 않는 `xdev` 경로가 정리된다.
- [ ] **AC4 (사이클 ④ — 스킴 allowlist와 미러 기준)**: `readTarget`이 `help://read/sources`·`git://status`·`session://x`에 `""`를 돌려주고 `a.md;b.md`에서 두 파일을 돌려주며, read-path 테스트가 통과한다.
- [ ] **AC5 (사이클 ⑤ — bash 입력 정리)**: `index.ts`에 `event.input?.cwd`·`event.input?.async` 참조가 없고 계약 문서 `:113`이 제거된 설정을 처방하지 않으며, `node --test .omp/extensions/harness/tests/async-bash-wiring.test.mjs`가 통과한다.
- [ ] **AC6 (사이클 ⑥ — 감사 도구 기준 갱신)**: `KNOWN_PROVIDERS`가 `omp://providers.md`(19.5.1) 표 id를 모두 포함하고 `harness-surface.md`가 D7의 항목을 담으며, `node --test .omp/extensions/harness/tests/harness-friction.test.mjs`가 통과한다.

---

## 7. 사이클 분할 제안 (`rule://harness-cycle_definition`)

이슈는 만들지 않았습니다. 번호는 제안 순서입니다.

| 사이클 | 범위 | 산출물 | 확인 문장 (1줄) |
|---|---|---|---|
| **① 새 이슈 — sloppy edit의 게이트·추적 복구** | C1 | `.omp/extensions/harness/gates/read-path.mjs`(`editTargets`), `index.ts:688-720`, `tests/read-path.test.mjs` | 읽지 않은 파일에 `@@:open` 편집을 보내면 `HARNESS BLOCK`으로 막힌다. |
| **② 새 이슈(`needs-decision`) — reviewer 중첩 스폰 토폴로지** | C2 | 결정 A/B → `.omp/config.yml` + `gates/harness-version-check.mjs` 또는 `.omp/agents/reviewer.md`·`.omp/rules/harness-agent_routing.md`·`AGENTS.md`(+`claudedocs/CLAUDEKR.md`) | depth 0 세션이 시작한 리뷰 1회가 이종 증거 사이드카를 남긴다. |
| **③ 새 이슈 — bash 도구 명령(`ast_edit`·`resolve`) 경로** | C3, U6, #21 재정의 | `index.ts`의 bash 분기, `gates/read-path.mjs`의 xdev 코드, `tests/xdev-dispatch.test.mjs` | 읽지 않은 파일의 `ast_edit` + `resolve`가 막히거나 write 원장에 남는다. |
| **④ #150에 합침 — 스킴 allowlist·셀렉터 미러 19.5.1** | C4, D5 | `gates/read-path.mjs:291-310`, `tests/read-path.test.mjs`, `tests/read-selector-oracle`, 계약 문서 `:87-88` | `readTarget('help://read/sources')`가 `""`를 돌려준다. |
| **⑤ 새 이슈 — bash 입력 `cwd`·`async` 제거 정리** | D1 | `index.ts:236,239,552,554,578,656`, 계약 문서 `:20,113`, `tests/async-bash-wiring.test.mjs` | `grep -n "input?.async\|input?.cwd" .omp/extensions/harness/index.ts`가 0건이다. |
| **⑥ 새 이슈 — 감사 도구 기준 갱신 (2026-11-17 ④ 이월)** | D7 | `.omp/skills/harness-friction/scripts/friction.mjs`, `references/harness-surface.md` | `node --test .omp/extensions/harness/tests/harness-friction.test.mjs`가 통과하고 `KNOWN_PROVIDERS`에 `kiro`·`verda`가 있다. |
| **#110에 합침** | D2, D3, D4, D6 | `AGENTS.md:17,70`, `claudedocs/CLAUDEKR.md`, `.omp/skills/bootstrap/SKILL.md:41,45,112`, `.omp/rules/harness-agent_routing.md:42`, `.omp/rules/harness-session_persistence.md:30` | `node scripts/docs-drift`가 0 error로 통과한다. |
| **⑦ 선택 — 실측** | U1~U5 | `.omp/rules/harness-harness_integration_contract.md` Known residual surfaces | verifier 스폰 1회, 한 메시지의 검증+커밋 1회, `read` `rev` 1회의 결과가 계약 문서에 인용돼 있다. |

①과 ②는 서로 독립이고 둘 다 게이트의 실효성에 닿으므로 먼저 하는 것을 권합니다. ③은 ①과 같은 파일을 고치므로 ① 뒤에 둡니다.

---

## 8. 범위 밖 (Out of Scope)

- 위 마찰의 수정과 이슈 생성 — 사용자가 분할안을 승인한 뒤 `gh-loop` Stage 1 절차로 합니다.
- 호스트 설정 변경(`edit.mode`, `task.maxRecursionDepth`, `task.agentModelOverrides`, `modelRoles.vision`).
- `harness-skill-tune` 지적 17건의 갱신 단계 — 이번에는 점검과 예약 이름 기준 갱신만 했습니다.
- 렌더된 시스템 프롬프트 diff, `harness-check --smoke`(#31에 남은 범위).
- 소비 리포 동기화(`scripts/harness-sync.sh` 화이트리스트)와 리포 밖 구성요소(Orca 상태 확장의 `ask` HTML 폼 대응 — `v19.1.0` RPC `ask` 변경).

## 9. 이 감사가 남긴 것

- 실측에 쓴 임시 파일은 `mktemp -d` 디렉터리 안에만 만들었고 감사 뒤 지웠습니다. 리포 안에서 바뀐 파일은 이 보고서, `.omp/skills/harness-friction/baseline.json`, `.omp/skills/harness-skill-tune/reserved-names.json` 셋입니다.
- 실측 중 `.omp/harness-state/read-log.txt`에 이 세션의 읽기가 기록됐습니다(gitignored 상태 파일).

## 10. 이슈 발행 (2026-12-12)

사용자가 분할안을 승인하면서 C2는 A(프로젝트 설정 `task.maxRecursionDepth: 2` + 세션 경고)로, C1은 임시 완화(`.omp/config.yml`의 `edit.mode: hashline`)를 포함하기로 정했습니다. 열린 `gh-loop` 이슈가 이미 5개여서 `gh-loop-issue.mjs`의 기본 상한(5)으로는 생성이 막히므로, 승인된 6건에 한해 `--cap 11`로 판정했습니다.

| 사이클 | 이슈 | 범위 |
|---|---|---|
| ① | #158 | C1 + 임시 완화 |
| ② | #159 | C2 (결정 A) |
| ③ | #160 | C3, U6, #21 재정의 |
| ④ | #150에 댓글로 합침 | C4, D5 |
| ⑤ | #161 | D1 |
| ⑥ | #162 | D7 |
| — | #110에 댓글로 합침 | D2, D3, D4, D6 |
| ⑦ | #163 | U1~U5 |
