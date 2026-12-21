# Proposal

## Why

The API validates requests and shapes responses with the third-party `nestjs-zod` library: a global `ZodValidationPipe`, a global `ZodSerializerInterceptor`, 15 `createZodDto` classes and `@ZodSerializerDto` on each handler. NestJS 12 now does the same natively for any Standard Schema library, Zod 4 included. It provides `StandardSchemaValidationPipe`, `StandardSchemaSerializerInterceptor`, a `schema` option on `@Body`/`@Query`/`@Param`, and `@SerializeOptions({ schema })`. The installed `@nestjs/common` 12.6.3 exports all of them.

Keeping a third-party layer that the framework now covers adds a dependency to track, plus a DTO class per schema that exists only to carry it. The project's only reason for DTO classes was this library, because it has no Swagger. The `nestjs-zod` usage dates from the starter, written before Nest 12 shipped this support.

## What Changes

- The global `ZodValidationPipe` becomes `StandardSchemaValidationPipe`, and the global `ZodSerializerInterceptor` becomes `StandardSchemaSerializerInterceptor`. The change applies to `app.module.ts` and to the auth test app factory.
- Request schemas move onto the parameter decorators: `@Body({ schema: SignUpRequestSchema }) body: SignUpRequest`, and the same for `@Query`. Handlers use the inferred types that `@repo/contracts` already exports.
- Response schemas move to `@SerializeOptions({ schema: TokenResponseSchema })` instead of `@ZodSerializerDto(TokenResponseDto)`.
- The `createZodDto` classes are deleted: the three `dto/` folders and the inline `SetAsideEventsResponseDto`.
- `AllExceptionsFilter` stops handling `ZodValidationException`. The native pipe throws a `BadRequestException` whose messages are already `path: message`, and the filter already joins message arrays with `; `. A request that fails validation therefore gets the same `400` body, with the same `message` text, as today.
- A test makes sure every `@Body` and `@Query` on every controller declares a schema. With the native pipe, a missing schema means no validation at all, not an error.
- `nestjs-zod` is removed from `apps/api`. AGENTS.md rule 4, `dev/adding-a-feature.md` and `dev/architecture.md` describe the new pattern.

Out of scope:

- Any change to request or response contracts, error bodies or status codes.
- OpenAPI/Swagger. The project has none, and adding it is a separate decision.
- The same change in `zen_dev_base_starter` and `zen_dev_mastra`, which share this API code. It will be offered once it is verified here, not copied unasked.
- The web app, which validates with Zod directly and never used `nestjs-zod`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. No requirement changes: every endpoint accepts and rejects the same input with the same responses. The change sets `skip_specs: true`. The existing API unit tests and the e2e suite check that the behavior holds.

## Impact

- `apps/api`: `app.module.ts`, `auth/auth-test-app.factory.ts`, the four controllers (`auth`, `jobs`, `uploads`, `set-aside-events`), the deleted `dto/` files, `common/filters/all-exceptions.filter.ts` and its spec, and `package.json` (drops `nestjs-zod`).
- Docs: `AGENTS.md` (rule 4), `dev/adding-a-feature.md`, `dev/architecture.md`.
- No database, contract, worker, web, infra or IAM change.
