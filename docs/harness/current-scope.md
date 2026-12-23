# Current Scope: classifier-comment-heredoc-176 (P2 thread)

**Created**: 2026-12-23
**Seed**: docs/harness/seed.yaml (task_id 20261223-163250-0815, v2)
**Thread-ID**: T-20261223101057-9df9
**Thread**: PR head 교차검증 반영 — 따옴표로 쓴 셸 이름의 heredoc

## Acceptance Criteria
- [x] AC3 — "(heredoc) `cat <<EOF⏎foo; npm test⏎EOF`, `cat > run.sh <<EOF⏎set -e; npm test⏎EOF`, `cat <<EOF⏎foo && npm test⏎EOF`, `cat <<EOF⏎# note; npm test⏎EOF`가 검증으로 분류되지 않아요(RED→GREEN 테스트). `<<WORD`, `<<-WORD`, 따옴표 친 구분자(`<<'EOF'`, `<<\"EOF\"`)를 다뤄요." — 이 스레드의 변경(`readsScript`가 명령 단어의 따옴표·백슬래시를 벗겨 읽음)은 셸이 읽는 heredoc의 판별만 넓혀요. AC의 네 형태와 따옴표 구분자 형태는 그대로 "검증 아님"이에요: `node --test .omp/extensions/harness/tests/backpressure-patterns.test.mjs` → tests 22 / pass 22 / fail 0(2026-12-23). 새로 고정한 줄(`#176: a heredoc a shell reads is executed`): `bash&>out.log<<EOF`, `(bash)<<EOF`, `"bash" <<EOF`, `'/bin/bash' <<'EOF'`, `\bash <<EOF`가 `test`, `passReliable=false`예요. bash 5.2.21 실측(`/tmp`, `npm` 대역)에서 이 형태들과 `b"a"sh <<EOF`, `cat <<EOF | "bash"`는 본문을 실행했고(exit 7), `"cat" <<EOF`·`echo "bash" <<EOF`·`"bash -x" <<EOF`는 실행하지 않았으며 분류기도 읽지 않아요.
- [x] AC4 — "(실패 쪽) `backpressure-failure-tracker`가 같은 형태의 줄을 어떻게 적는지 재고 결과를 적어요. 본문이 \"재지 않았어요\"로 남긴 것이에요." — 통합 계약 문서 §3 "Comments and heredoc bodies are not commands"의 셸이 읽는 heredoc 문장에 이름을 읽는 방식(따옴표 제거, 공백·리다이렉션·괄호에서 끝남)과 실측을 더하고, 잔존면 (1)에서 이제 읽히는 형태(`(bash)<<EOF`, `bash&>out<<EOF`)를 빼고 변수로 부른 셸(`$SHELL <<EOF`)과 "그 옆 커밋이 더는 보류되지 않는다"를 더했어요. 실패 쪽 기록 방식은 기존 셸-fed 형태와 같아요(직접 실행에서 `FAIL`, `PASS`는 기록하지 않음).
- [x] AC6 — "하네스 suite와 `node scripts/docs-drift`가 통과해요." — `node --test .omp/extensions/harness/tests/*.test.mjs` → tests 981 / pass 981 / fail 0(2026-12-23, 이 스레드의 편집 뒤 세 번째 실행). 앞의 두 실행은 각각 다른 FIFO 예산 테스트 1건(`review-gate.test.mjs:1161`, `hook-gates.test.mjs:1467`)이 실패했고, 호스트 부하(load average 4.9, 다른 omp 세션 병행) 아래의 시간 민감 테스트예요 — `review-gate.test.mjs`만 돌리면 88/88이에요. `node scripts/docs-drift` → `[docs:drift] OK (0 errors, 0 warnings)`(스레드 재개 전).
