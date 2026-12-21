# Current Scope: parallel-verification-commit-block-172

**Created**: 2026-12-21
**Seed**: docs/harness/seed.yaml (task_id 20261221-072324-f304, v1)
**Issue**: #172

## MUST
- 결과가 아직 기록되지 않은 검증 bash 호출이 있는 동안 온 `git commit`의 `tool_call`을 `HARNESS BLOCK`으로 막고 "검증 결과를 본 뒤 다음 메시지에서 커밋"을 안내합니다(결정 C).
- 검증 호출의 등록은 bash `tool_call` 핸들러의 첫 `await` 앞에서 합니다.
- 막지 않아야 하는 경우(검증 결과가 온 뒤의 커밋, 검증이 아닌 bash 호출과 함께 온 커밋, 커밋이 아닌 git 명령)를 테스트로 고정합니다.
- omp 19.7.1 픽스처에서 u2a5 형태를 다시 재고 계약 문서 Known residual surfaces U2 (a)를 닫힌 것으로 고칩니다.
- 결정 C가 정하지 않은 설계 선택은 가장 보수적인 쪽으로 정하고 PR 본문에 적습니다.

## MUST NOT
- 같은 메시지의 `read` + `write` 거짓 차단, 60초 전경 창을 넘긴 검증의 무기록(#40·#161), bash로 한 파일 변경의 무효화 누락을 고치지 않습니다.
- 한 bash 호출 안의 `테스트; git commit`을 건드리지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`)을 실측으로 바꾸지 않습니다. 중첩 세션이 `report_issue`를 호출하게 두지 않습니다.
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/extensions/harness/tests/parallel-verification-commit.test.mjs`의 AC1 테스트 7건. RED(구현 전, 2026-12-21): 13건 중 11건 실패 — `AssertionError: a commit beside a running verification must be blocked` 10건, `turn_start` 핸들러 부재 `TypeError` 1건. GREEN: 13건 통과. 실패하는 검증(`details.exitCode: 1` → `FAIL`)과 통과하는 검증(`PASS`) 각각에서 커밋 `tool_call`이 `{ block: true }`이고 reason이 `HARNESS BLOCK: a verification is still running, so this commit cannot be judged: node --test probe-lib.test.mjs` … `Read its result first, then run the commit in a LATER message.`입니다. 등록 순서: 검증 `tool_call` 핸들러를 `await`하지 않고 곧바로 보낸 커밋 `tool_call`도 막히고(첫 `await` 앞 등록), `tool_result` 핸들러가 판정을 쓰는 중에 온 커밋도 막힙니다. 프로젝트 등록 러너(`verify-commands.json`), 60초 창 이관(`details.async.state: "running"`), `toolCallId` 없는 호출도 진행 중으로 봅니다.
- [x] AC2 — 같은 파일의 AC2 테스트 6건: 검증 결과가 기록된 뒤의 커밋(`FAIL`·`PASS` 각각, AC1 테스트의 후반), 검증이 아닌 bash 호출 6종(`sleep 5`, `git status --short`, `echo "npm test"`, `grep -rn "node --test" docs`, `node scripts/build-index.mjs`, `ls -la`)과 함께 온 커밋, 진행 중인 검증 옆의 커밋이 아닌 명령 8종(`git status --short`, `git add -A`, `git diff --stat`, `git log --oneline --grep=commit -3`, `git show HEAD:commit.txt`, `git stash list`, `echo "git commit -m x"`, `npm test`)이 막히지 않습니다. 한 bash 호출 안의 `node --test … && git commit …`은 자기 자신으로는 막히지 않고, 결과가 오지 않은 검증은 `turn_start`에서 풀리며, 하네스가 막은 검증 호출과 다른 세션의 검증은 진행 중으로 세지 않습니다.
- [x] AC3 — 2026-12-21 omp 19.7.1, `/tmp/ghloop172/`(이 리포 `b4ff1c2` 복제, approved seed + 전부 `[x]` scope, 스테이징한 medium risk 변경, 4초 테스트, `omp -p --no-session --tools=bash` + 캡처 확장, `dev.autoqa: false`·memory off 오버레이). 대조(변경 전 확장, 실패하는 테스트 + 커밋 한 메시지): 커밋 착지 `58d2ddd`, `FAIL`은 +4.45s. 변경 뒤 같은 메시지: 커밋 결과가 `HARNESS BLOCK: a verification is still running, so this commit cannot be judged: node --test probe-lib.test.mjs`, pre-commit 훅 미기동, HEAD 불변(`0358ccf`), `FAIL` 기록. 다음 메시지의 커밋: 실패한 테스트 뒤 `HARNESS BLOCK: Last verification failed: test: node --test probe-lib.test.mjs`(HEAD 불변), 통과한 테스트 뒤 착지(`543c4de`). 계약 문서 `.omp/rules/harness-harness_integration_contract.md` U2 (a)가 "closed by #172"로 바뀌고 Required Gates 6에 in-flight verification block을 적었습니다. 중첩 세션 5회의 캡처 로그에 `report_issue` 0건.
- [x] AC4 — `node --test .omp/extensions/harness/tests/*.test.mjs` → `tests 944 / pass 944 / fail 0`(2026-12-21, 문서 편집 뒤), `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`.
