# Tasks

The order follows the vertical slice. No contracts or db work is needed: the schemas and inferred types already live in `@repo/contracts`. All the work is in `apps/api`, plus docs. The e2e run in 4.2 needs the `e2e` stage (`pnpm infra:deploy e2e`).

## 1. API: wiring and error body (D1, D3)

- [x] 1.1 In `app.module.ts` and `auth/auth-test-app.factory.ts`, bind `StandardSchemaValidationPipe` (default options) as `APP_PIPE` and `StandardSchemaSerializerInterceptor` as `APP_INTERCEPTOR`, both from `@nestjs/common`.
- [x] 1.2 In `common/filters/all-exceptions.filter.ts`, remove the `ZodValidationException` branch and the `nestjs-zod` and `zod` imports. In its spec, replace the `ZodValidationException` case with one that throws what the native pipe throws for the same invalid input (a `BadRequestException` with `path: message` strings), and assert the same `message` text the old case expected.

## 2. API: schemas on the decorators (D2)

- [x] 2.1 `auth.controller.ts`: `@Body({ schema })` with `SignUpRequest` / `SignInRequest`, and `@SerializeOptions({ schema })` for `TokenResponseSchema` (3 handlers) and `CurrentUserSchema`, returning the contract types. Delete `auth/dto/auth.dto.ts`.
- [x] 2.2 `jobs.controller.ts`: `@Query({ schema: JobListQuerySchema })`, `@Body({ schema: ReviewRequestSchema })`, and `@SerializeOptions({ schema })` for the list and detail responses. Delete `jobs/dto/job.dto.ts`.
- [x] 2.3 `uploads.controller.ts` and `set-aside-events.controller.ts`: the same. Delete `uploads/dto/upload.dto.ts` and the inline `SetAsideEventsResponseDto`.
- [x] 2.4 Remove `nestjs-zod` from `apps/api/package.json`, run `pnpm install`, and confirm that `grep -r "nestjs-zod\|createZodDto\|ZodSerializerDto" apps/api/src` finds nothing.

## 3. API: tests (D4)

- [x] 3.1 Add `common/schemas-declared.spec.ts`. For every controller registered in `AppModule`, read `ROUTE_ARGS_METADATA` for each handler and fail, naming the controller and handler, if a `BODY` or `QUERY` argument has no `schema`. Check that it works: removing the schema from `@Body` in `uploads.controller.ts` makes the test fail, and putting it back makes it pass.
- [x] 3.2 Make sure the global serializer is covered. A controller spec must show a response dropping a field its schema doesn't declare (for example, a job list item with an extra property from a stubbed service). Add one to `jobs.controller.spec.ts` if none exists. The existing `400` tests (sign-up, sign-in, uploads, review, job list query) pass unchanged.

## 4. Docs and end to end

- [x] 4.1 Update `AGENTS.md`: drop `nestjs-zod` from the `apps/api` line, and replace rule 4's `createZodDto()` / `@ZodSerializerDto` bullet with schemas on `@Body`/`@Query`/`@Param` and `@SerializeOptions({ schema })`, using the global `StandardSchemaValidationPipe` and `StandardSchemaSerializerInterceptor`. Update `dev/adding-a-feature.md` (steps 1 and 3) and `dev/architecture.md` (lines 342–344) to match.
- [x] 4.2 Run `pnpm test:e2e` with the `e2e` stage deployed. All tests pass unchanged, including the API contract tests that check `400` bodies.

## 5. Verification

- [x] 5.1 Run from the repository root: `pnpm turbo build`, `pnpm turbo typecheck`, `pnpm turbo lint`, `pnpm turbo format:check` and `pnpm turbo test`. Then decide with the user whether to destroy the `e2e` stage.

## Workflow follow-up

- Archive the change once verified. There is no spec delta to sync.
- Offer the same change for `zen_dev_base_starter` and `zen_dev_mastra`, which share this API code.
