# Tasks

## 1. API

- [x] 1.1 Failing test: a decision accepted while the database is down is not reported as a failure, and sending it again is not refused.
- [x] 1.2 `JobReviewer`: wait for acceptance, then briefly for the result, with an Update ID made from the decision.
- [x] 1.3 `POST /jobs/:id/review` answers `202` for accepted but not saved, and the `503` says it is safe to send again.
- [x] 1.4 Tests on the time-skipping server: slow save, worker down, same decision again, different decision, refusals.

## 2. Web

- [x] 2.1 `reviewJob` says whether the decision is saved; the review panel shows that it is being saved.

## 3. Verification

- [x] 3.1 The worker's replay tests still pass, with no workflow change.
- [x] 3.2 Docs: the `jobs/` READMEs and the concept pages.
- [x] 3.3 `pnpm turbo build`, `typecheck`, `lint`, `format:check`, `test`, `docs:check`; `openspec validate confirm-accepted-reviews --strict`.
