# Current Scope: bash-input-cwd-async-removal-161

**Created**: 2026-12-17
**Seed**: docs/harness/seed.yaml (task_id 20261217-063933-2fb6, v1)
**Issue**: #161

## MUST
- `.omp/extensions/harness/index.ts`에서 `event.input?.cwd`·`event.input?.async` 분기와 그 주석을 지우고, 그 값을 받던 쪽(`crossRepoBashVerdict`의 `toolCwd` 인자, destructive-guard payload의 `cwd`·`async` 필드)을 함께 정리합니다.
- 통합 계약 문서의 `cwd` 입력·백그라운드 서술을 19.x 실측(60초 전경 창 이관, `cmd &`와 `details.backgroundJobs`)으로 다시 쓰고 제거된 설정 이름을 처방에서 뺍니다.
- `async-bash-wiring.test.mjs`를 두 결과 형태로 갱신하고, `cwd` 입력에 기대던 테스트를 선행 `cd`로 옮깁니다.
- 지원 기준 버전(omp 19.4.10 이상)과 그 미만에서의 영향을 계약 문서와 `CHANGELOG.md`에 적습니다(사용자 결정 2026-12-17).
- 범위 4(`&`로 띄운 검증의 breadcrumb `PENDING`)는 검토하고, 넣지 않으면 이유를 계약 문서에 적습니다.

## MUST NOT
- 18.x 호환 분기를 두지 않고, 이 항목으로 결정 요청을 다시 열지 않습니다.
- named service 라우팅(#45), cross-repo 가드의 `cd` 모델(#156), `event.input.env` 리더를 고치지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `grep -n "input?.async\|input?.cwd" .omp/extensions/harness/index.ts` → 0건(exit 1, 2026-12-17 마지막 코드 편집 뒤). `snapshotHead`의 `async` 조기 반환과 `cwdInput` 조합, bash `tool_call`의 payload `cwd`·`async` 필드와 cross-repo 가드용 `cwdInput`, bash `tool_result`의 `cwdInput`을 지웠고 쓰이지 않게 된 `isAbsolute`·`absolutize` import도 뺐습니다. 받는 쪽은 `gates/cross-repo.mjs` `crossRepoBashVerdict({ command, sessionCwd, env })`로 `toolCwd` 인자를 없앴습니다(`destructive-guard.mjs`·`commit-gates.mjs`는 처음부터 `tool_input.command`만 읽어 고칠 곳이 없었습니다). 18.x 호환 예외 경로는 쓰지 않았습니다. RED → GREEN: 남은 `cwd`·`async` 키가 판정을 움직이지 않는다는 테스트 3건(`backpressure-roots` "a leftover `cwd` input moves nothing", `commit-landed-handlers` (p), `cross-repo` wiring의 `stray`)이 구현 전에 실패하고 구현 뒤 통과했습니다. 2026-12-17 omp 19.6.0 실측으로 스키마에 없는 `cwd`·`async` 키가 `event.input`에 그대로 실려 오고 명령은 세션 디렉터리에서 도는 것을 확인했으므로, 이 리더는 지원 버전에서도 판정을 어긋나게 하던 경로였습니다. 이 워크트리의 중첩 세션 스모크(`cwd: "/tmp"`를 실은 `node --test …async-bash-wiring.test.mjs` 호출)는 이 워크트리의 `test-history.json`에 PASS를 남겼습니다.
- [x] AC2 — `.omp/rules/harness-harness_integration_contract.md`의 백그라운드 절(현재 `- **Runs that outlive the call are NOT recorded**`, 이슈 작성 시점 `:113`)이 `bash.autoBackground.*`를 "omp `19.4.10`이 제거했다"는 사실로만 언급하고 처방하지 않습니다. 60초 이관은 `details: { async: { state: "running", jobId: "sleep-1", type: "bash" }, timeoutSeconds, trace }`, `cmd &`는 `details: { backgroundJobs: [{ id, token, pid, label, observeOnly: true, streams: true }], access, timeoutSeconds, trace, wallTimeMs, … }`로 2026-12-12 omp 19.5.1 실측 형태를 인용하고 2026-12-17 19.6.0 재실측을 함께 적었습니다. 60초를 넘는 검증의 처방은 `pty: true` 또는 분할이며(`sleep 66` + `timeout: 120`은 이관, `pty: true`를 더하면 66.4초 뒤 일반 결과 — 같은 날 실측. 창은 60초 또는 deadline 1초 전 중 먼저라 `timeout`을 늘려도 길어지지 않습니다 — 리뷰 r1 노트로 문구를 바로잡았습니다), `bash.autoBackground.thresholdMs` 처방은 뺐습니다. 범위 4는 넣지 않고 이유를 같은 절에 적었습니다(결과는 줄의 전경 부분의 종료 코드이고 `npm test &`와 `./server & npm test`를 가르려면 줄 해석이 필요하며, `&`가 든 줄은 backpressure에 기록되지 않습니다). `cwd` 입력 서술은 cross-repo 가드 절, #149 잔존면, #58 대상 워크트리·정적 경계, 커밋 착지 절에서 세션 cwd 기준으로 고쳤습니다.
- [x] AC3 — `node --test .omp/extensions/harness/tests/async-bash-wiring.test.mjs` → 3 pass / 0 fail(2026-12-17). 소스 정규식 검사를 실제 핸들러 구동으로 바꿨고, 픽스처는 19.6.0 캡처입니다: 60초 이관(`details.async.state: "running"`) 결과는 기록된 FAIL·`backpressure-last-fail`·`test-history.json`을 그대로 두고 breadcrumb을 `PENDING`으로 남기며 기록된 PASS도 바꾸지 않습니다. `cmd &`(`details.backgroundJobs`, `details.async` 없음) 결과는 `node --test a.test.mjs &`·`npm test &`·`npm test > out.log 2>&1 &`·`(npm test) &`·`nohup npm test &`·`./server & npm test` 여섯 줄 모두 판정 상태를 바꾸지 않고, `./server & npm test`가 실패로 끝나도(exit 1) 기록된 FAIL을 바꾸지 않습니다. 전체 suite `node --test .omp/extensions/harness/tests/*.test.mjs` → 931 pass / 0 fail(마지막 코드 편집 `8957b4f` 뒤), `node scripts/docs-drift` → 0 errors(구현 직후 `OK (0 errors, 0 warnings)`, 이 scope가 있는 동안은 `Closeout pending` 경고 1건).
- [x] AC4 — 계약 문서에 "Supported omp Version" 절을 더했습니다: omp `19.4.10` 이상 지원(#161, 사용자 결정 2026-12-17, 호환 분기 없음), 그 미만에서의 영향 세 가지(`cwd: <다른 리포>` 커밋·푸시가 세션 리포로 판정돼 ② 레일에 걸리지 않고 착지 breadcrumb은 `BLOCKED`, 그 `cwd` 아래 상대 경로 변경이 ① 레일에 걸리지 않음, 그 `cwd`로 돌린 검증의 PASS/FAIL이 세션 워크트리에 기록됨)와 `async: true`는 판정을 바꾸지 않는다는 점을 적었습니다. `CHANGELOG.md` `[Unreleased]`의 `fix(harness): #161` 항목이 같은 기준 버전과 영향을 적습니다.

## 확인 문장 (이슈 #161)

"`index.ts`가 제거된 bash 입력을 읽지 않고, 계약 문서가 제거된 설정을 처방하지 않아요." — 성립했습니다. `grep -n "input?.async\|input?.cwd" .omp/extensions/harness/index.ts`는 0건이고, bash 호출의 `event.input`에서 읽는 것은 `command`와 `env`뿐입니다. 계약 문서에서 `autoBackground`가 나오는 곳은 "omp `19.4.10`이 제거했다"는 서술(지원 버전 절, 백그라운드 절)과 2026-09-24 재현 기록뿐이며 `thresholdMs`를 올리라는 처방은 없습니다. 코드 커밋 `468912f` 앞의 reviewer 3-pass r1(`docs/reviews/review-2026-12-17-154816`, staged diff `65093e5a…`, PASS WITH NOTES, 패널 `openai-codex/gpt-6-astra`·`anthropic/claude-opus-5-5`·`google-ai-ultra/gemini-4-neon` 3인 전원 ok + code-reviewer PASS, contested 0)의 노트는 `8957b4f`에서 반영했습니다(반영하지 않은 2건과 이유는 그 커밋 메시지에 있습니다).
