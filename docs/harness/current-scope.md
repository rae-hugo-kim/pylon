# Current Scope: classifier-comment-heredoc-176

**Created**: 2026-12-23
**Seed**: docs/harness/seed.yaml (task_id 20261223-163250-0815, v1)
**Issue**: #176

## MUST
- 분류기가 세그먼트 분할 전에 셸 주석(따옴표 밖·단어 첫머리의 `#`부터 줄 끝까지)과 heredoc 본문(`<<WORD`, `<<-WORD`, 따옴표 친 구분자)을 버려, 거기에만 적힌 검증 명령을 검증으로 읽지 않습니다.
- 따옴표 안의 `#`, 단어 중간의 `#`, 검증 뒤의 주석, `$#`·`${#arr[@]}`는 지금과 같이 읽히게 테스트로 고정합니다.
- `backpressure-failure-tracker`가 같은 형태의 줄을 어떻게 적는지 재고 적습니다.
- 계약 문서 Known residual surfaces U2 (a)의 (v)에서 예시 `echo ready # note; npm test`를 고칩니다.
- 사용자 결정이 정하지 않은 설계 선택은 가장 보수적인 쪽으로 정하고 PR 본문에 적습니다.

## MUST NOT
- 개행 뒤의 검증, alias 뒤의 검증을 분류기가 못 보는 것과 `isGitCommit`의 오독(`git commit --dry-run`, `git ci`)을 고치지 않습니다.
- 이 워크트리와 메인 체크아웃의 `.omp/harness-state/`, 호스트 설정(`~/.omp`)을 실측으로 바꾸지 않습니다.
- 새 이슈를 만들지 않습니다(범위 밖 관찰은 PR 본문에 적습니다).
- 버전 범프·태그·머지·force-push를 하지 않습니다.

## Acceptance Criteria
- [x] AC1 — `.omp/extensions/harness/tests/backpressure-patterns.test.mjs`의 `#176: a verification that sits inside a shell comment is not classified`(16줄 — AC의 세 형태와 `bash -c 'true # && npm test'`, `;`·탭·개행·`&`·`|`·`(`·서브셸의 `)`·백슬래시-개행 뒤의 `#`, 주석 안의 따옴표 글자, `bash -c "true" # "; npm test"`, `# npm test`, `echo ready # npm test`). RED(구현 전, 2026-12-23): 파일 19건 중 `#176` 5건 실패, 이 테스트는 `AssertionError: should NOT be verification: "echo ready # note; npm test"`. GREEN: 통과. 변경 전 분류기(main `74f013b`)의 판독은 세 형태 모두 `test`, `passReliable=true`였고 변경 뒤는 "검증 아님"입니다(`/tmp` 실측 표의 4·6·8행).
- [x] AC2 — 같은 파일의 `#176: a \`#\` that begins no comment hides nothing, and a comment after the verification changes nothing`: `echo "a # b"; npm test`, `echo 'a # b'; npm test`, `echo a#b; npm test`, `echo $# ; npm test`, `echo ${#arr[@]}; npm test`, `echo $((2#101)); npm test`, `echo \# x; npm test`, `echo \ #x; npm test`, `echo ""#x; npm test`, CR 뒤의 `#`, `npm test # run the suite`, `bash -c 'npm test -q' # '`가 `{ isVerification: true, type: 'test', passReliable: true }`입니다(변경 전과 같습니다). 비범위인 개행 판독이 그대로인 것은 `#176: dropping a comment or a heredoc body does not promote the next line`이, 변경 전에 `passReliable`이 아니던 명령이 변경 뒤에도 아닌 것은 `#176: no command is passReliable that was not before`가 고정합니다(`npm test # then; deploy`는 전처럼 `PASS`를 남기지 않습니다).
- [x] AC3 — 같은 파일의 `#176: a verification that sits inside a heredoc body is not classified`(18줄 — AC의 네 형태와 `cat <<EOF⏎npm test⏎EOF`, `<<'EOF'`·`<<"EOF"`·`<<\EOF`·`<< EOF`·`<<-EOF`(탭 들여쓴 본문과 구분자), `-` 없는 탭 들여쓴 구분자 줄, 백슬래시-개행으로 이어진 구분자 줄, 구분자 줄이 없는 heredoc, 본문 안의 따옴표 글자, 연산자 바로 뒤의 본문, 한 줄의 heredoc 둘, heredoc 줄의 주석, 중첩 셸 안). RED: `AssertionError: should NOT be verification: "cat <<EOF\nfoo; npm test\nEOF"`. GREEN: 통과. heredoc이 본문만 가린다는 것은 `#176: a heredoc hides only its body`, 셸이 읽는 heredoc은 `#176: a heredoc a shell reads is executed — classified, but never passReliable`, 스캐너가 따라가지 못하는 구문은 `#176: a command the scanner does not model is read both ways`와 `#176: a \`<<\` the scanner cannot follow hides a body of unknown extent`가 고정합니다. 새 코드의 한 줄 변이 50종이 `#176:` 9건 중 한 건 이상을 실패시킵니다(`/tmp` 변이 검사).
- [x] AC4 — 2026-12-23 `/tmp` 실측(bash 5.2.21, `npm test`가 돌면 표시를 남기는 `npm` 대역, 임시 리포, 변경 전 = main `74f013b`의 사본). `PASS`가 기록된 상태에서 실패하는 줄 `false # note; npm test`, `false # && npm test`, `bash -c "false # note; npm test"`, `cat no-such-file <<EOF⏎foo; npm test⏎EOF`, `cat > no-such-dir/run.sh <<EOF⏎set -e; npm test⏎EOF`, `cat no-such-file <<EOF⏎foo && npm test⏎EOF`, `cat no-such-file <<EOF⏎# note; npm test⏎EOF`(일곱 줄 모두 대역 미실행, exit 1)를 `backpressure-failure-tracker`에 주면 변경 전에는 `backpressure-status`가 `FAIL`, `backpressure-last-fail`이 `test: <줄>`이 됐습니다(실행된 적 없는 테스트의 `FAIL`, 과차단). 실제 `index.ts` 핸들러를 거치면 한 줄 주석 형태 둘만 그랬고, 중첩 `bash -c`와 heredoc 줄은 `verificationCwd`가 `null`이라 전에도 기록되지 않았습니다. 변경 뒤에는 두 경로 모두 아무것도 적지 않고 `PASS`가 남습니다. 성공 쪽(확인 문장): `FAIL`이 기록된 상태에서 exit 0인 일곱 형태가 변경 전에는 `backpressure-tracker` 직접 실행에서 `PASS`를 적었고(어댑터 경로는 한 줄 주석 형태 둘), 변경 뒤에는 두 경로 모두 `FAIL`이 남습니다. 결과는 통합 계약 문서 §3 "Comments and heredoc bodies are not commands"와 `CHANGELOG.md`에 적었습니다.
- [x] AC5 — `.omp/rules/harness-harness_integration_contract.md` Known residual surfaces U2 (a)의 (v): 예시를 `true || npm test`(오른쪽이 실행되지 않는데 옆의 커밋이 보류됨 — 2026-12-23 핸들러 실측)로 바꾸고 "until #176 the example here was `echo ready # note; npm test`, which the classifier no longer reads as a test and which no longer holds a commit"을 적었습니다. `git diff --word-diff`로 그 줄에서 이 구절만 바뀐 것을 확인했습니다. 변경 뒤 `echo ready # note; npm test` 옆의 커밋은 보류되지 않습니다(실측 표 4행, commit held `true → false`).
- [x] AC6 — `node --test .omp/extensions/harness/tests/*.test.mjs` → `tests 981 / pass 981 / fail 0`(2026-12-23, 마지막 코드·문서 편집 뒤). 앞선 실행 한 번은 `harness-version-check.test.mjs:179`(캐시 창) 1건이 실패했는데, 그 파일만 세 번 다시 돌리면 40/40이고 파일 자신이 WSL2 시계 역행으로 흔들린다고 적은 테스트입니다(이번 변경과 무관). `node scripts/docs-drift` → `[docs:drift] WARN (0 errors, 1 warnings)` — 경고는 `Closeout pending`(AC가 모두 체크됐고 seed가 아직 `approved`)이고 closeout 커밋에서 사라집니다.
