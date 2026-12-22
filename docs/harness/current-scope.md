# Current Scope: envrc-git-retarget-warning-173

**Created**: 2026-12-22
**Seed**: docs/harness/seed.yaml (task_id 20261222-054113-2157, v1)
**Issue**: #173

## MUST
- 세션에 적용되는 `.envrc`에 `GIT_DIR`·`GIT_WORK_TREE`·`GIT_INDEX_FILE`·`GIT_COMMON_DIR`·`CDPATH` 대입이 있으면 세션 시작 때 변수 이름과 파일 경로를 담은 `HARNESS WARNING`을 냅니다(결정 B).
- 커밋이 만들어진 증거가 있고 세션 HEAD가 그대로인 커밋은 breadcrumb을 `BLOCKED`가 아닌 새 결과로 적고 도구 결과에 경고를 붙입니다(결정 D, 좁힌 조건).
- 증거가 없는 경우(훅이 막은 커밋이 `|| true`·`; echo`로 가려진 경우 포함)는 지금처럼 `BLOCKED`로 두고 `gh-loop-detect`가 계속 잡는 것을 테스트로 고정합니다.
- omp 19.7.1 픽스처에서 #163 U4 형태를 다시 재고 계약 문서 Known residual surfaces U4를 고칩니다. 커밋이 다른 리포에 착지하는 것 자체는 잔존면으로 남겨 적습니다.
- 결정이 정하지 않은 설계 선택은 가장 보수적인 쪽으로 정하고 PR 본문에 적습니다.

## MUST NOT
- 커밋·푸시를 막지 않습니다(본문의 C).
- `source_env`·계산된 값·`.env`(`load_dotenv`) 경로를 읽지 않습니다. #171(`event.input.env` 리더)과 #156(cross-repo `cd` 모델)을 건드리지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`), 호스트의 direnv 허용 목록을 실측으로 바꾸지 않습니다. 중첩 세션이 `report_issue`를 호출하게 두지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/extensions/harness/tests/envrc-retarget.test.mjs` 10건. RED(구현 전, 2026-12-22): 파일 전체가 `ERR_MODULE_NOT_FOUND`(`gates/envrc-retarget.mjs` 없음)로 실패. GREEN: 10건 통과. 세션 디렉터리의 `.envrc`가 `GIT_DIR`·`GIT_WORK_TREE`를 대입하면 `envrcRetargetWarning`이 `HARNESS WARNING: \`<S>/.envrc\` assigns GIT_DIR, GIT_WORK_TREE. …`를 돌려주고(다섯 이름 각각, 대입된 이름만), `.envrc`가 없거나 그런 대입이 없으면 `null`입니다. 적용 파일은 세션 디렉터리에서 위로 가장 가까운 `.envrc`입니다(조상 파일 적용, 더 가까운 파일이 가림, `.envrc`라는 디렉터리는 건너뜀). 배선: `session_start`가 `ctx.ui.notify(…, "warning")`으로 한 번 알리고, 첫 `before_agent_start`가 같은 문장을 `harness-reminder` 메시지로 돌려주며 둘째 호출은 `undefined`, 다시 온 `session_start` 뒤에는 한 번 더 냅니다. UI 없는 세션도 에이전트에게는 전달하고, 대입이 없으면 두 핸들러 모두 아무것도 내지 않습니다.
- [x] AC2 — `.omp/extensions/harness/tests/commit-landed-handlers.test.mjs`의 "#173" 테스트 7건 중 AC2 2건과 `breadcrumb-tracker.test.mjs` 2건. RED: `actual: { kind: 'commit', result: 'BLOCKED', … }` / `expected: { … result: 'ELSEWHERE', printed: 'ff10124' … }` 등 3건 실패(핸들러 2, 트래커 1). GREEN: 통과. 세션 리포 S에서 친 `git commit -m "probe: u4 plain commit"`의 커밋이 다른 리포 E에 만들어지고(실제 커밋의 출력 `[main <해시>] probe: u4 plain commit`을 도구 결과로 넣음) S의 HEAD가 그대로면, breadcrumb이 `{ kind: 'commit', result: 'ELSEWHERE', printed: <E의 해시> }`(`hash` 없음)이고 도구 결과 끝에 `HARNESS WARNING: this \`git commit\` printed a commit summary (\`<해시>\`), but <S> — the repository its command line targets — recorded no commit and holds no object <해시>. …`가 붙으며 cycle-boundary 안내는 없습니다. git이 찍는 요약 줄 네 형태(root commit, detached HEAD, amend, 대괄호가 든 제목)를 실제 커밋으로 확인했습니다.
- [x] AC3 — 같은 파일의 AC3 테스트 2건과 그 밖의 고정 3건, `gh-loop-detect.test.mjs` 1건. `git commit -m x || true`, `git commit -m x; echo done`, `git commit -m x 2>&1 | tail -1`, `git commit -q -m x || true`(exit 0, 요약 줄 없음, HEAD 그대로)는 `BLOCKED`이고 경고가 없으며, 그 breadcrumb을 `fromBreadcrumb`에 넣으면 `Commit failed: git commit …` finding 1건이 나옵니다(구현 전에도 통과 — 현재 동작의 고정). 증거가 되지 않는 것: 지켜본 리포에 있는 해시의 요약 줄(같은 호출의 `cherry-pick`), `[pid 1234] …`·16진수가 아닌 해시·줄 중간의 대괄호, 커밋 없이 HEAD가 움직인 경우(`reset` 옆의 커밋) — 모두 `BLOCKED`. 지켜본 리포가 기록한 커밋은 전처럼 착지로 적힙니다. `gh-loop-detect`는 `ELSEWHERE`를 finding으로 만들지 않고 옆의 `BLOCKED`는 만듭니다.
- [x] AC4 — 2026-12-22 omp 19.7.1, `/tmp/ghloop173/`(이 리포 `dba4d70` 복제 S·E·C, `core.hooksPath=.githooks`, 복제된 그대로의 닫힌 seed — 문서 한 건 커밋은 E의 게이트를 통과하므로 준비 커밋 없음, `S/.envrc`가 `GIT_DIR=E/.git`·`GIT_WORK_TREE=E`를 내보냄, 내장 `direnv allow`를 `XDG_DATA_HOME`·`XDG_CONFIG_HOME`을 `/tmp`로 돌린 채 실행, `omp -p --no-session --no-title --tools=bash` + 캡처 확장, `dev.autoqa: false`·memory off 오버레이, `PI_AUTO_QA=0`). 대조(변경 전 확장 `dba4d70`): 커밋이 E에 착지(`767edaf`), S의 breadcrumb `BLOCKED`, 하네스 메시지 없음. 변경 뒤: 세션 시작 때 확장 로거에 `warn`으로 경고가 남고 첫 provider 요청에 `customType: "harness-reminder"`로 `HARNESS WARNING: \`<S>/.envrc\` assigns GIT_DIR, GIT_WORK_TREE. …`가 실렸으며, 같은 커밋은 여전히 E에 착지했고(`7328851`, S HEAD `dba4d70` 그대로) 도구 결과 끝에 `HARNESS WARNING: this \`git commit\` printed a commit summary (\`7328851\`) …`가 붙었고 S의 breadcrumb은 `{"kind":"commit","result":"ELSEWHERE","printed":"7328851",…}`입니다. 대조 C(`.envrc` 없음, 코드 파일 스테이징): `git commit -m … || true`가 훅에서 막혀 `BLOCKED`, #173 경고 없음, `gh-loop-detect` finding 1건. 추가 3회: 세션 리포의 부모 디렉터리에 있는 `.envrc`도 적용되고 경고가 그 파일을 가리킴, 승인되지 않은 `.envrc`와 `bash.direnv: off`에서는 `GIT_DIR`이 비어 있는데 경고는 나옴. 중첩 실행 8회, `report_issue` 호출 0건. 계약 문서: "Required Gates" 1에 `.envrc` retarget warning, §3에 "A commit made elsewhere", Known residual surfaces U4를 "conflict (#173)"에서 "warned and attributed since #173 … the landing itself stays a residual"로 고치고 남는 것·재지 못한 것을 적었습니다.
- [x] AC5 — `node --test .omp/extensions/harness/tests/*.test.mjs` → `tests 967 / pass 967 / fail 0`(2026-12-22), `node scripts/docs-drift` → `OK (0 errors, 0 warnings)`. README.md·README.en.md의 `gates/` 개수를 25에서 26으로 고쳤습니다(새 헬퍼 `envrc-retarget.mjs`; 고치기 전에는 docs-drift가 "Structure count mismatch" 2건으로 실패).
