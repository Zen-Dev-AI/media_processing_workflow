# Design

## Context

See proposal.md (Why). The current setup in `apps/api`:

- **Global wiring.** `app.module.ts` binds `ZodValidationPipe` as `APP_PIPE` and `ZodSerializerInterceptor` as `APP_INTERCEPTOR`. `auth/auth-test-app.factory.ts` does the same for the auth test apps.
- **Request validation.** The pipe finds the schema through the parameter's TypeScript type. The parameter must therefore be a class made by `createZodDto(Schema)`: `SignUpRequestDto`, `SignInRequestDto`, `ReviewRequestDto`, `CreateUploadDto` (bodies) and `JobListQueryDto` (query).
- **Response validation.** It works the same way: `@ZodSerializerDto(TokenResponseDto)` on 9 handlers, with 6 response DTO classes.
- **Error body.** `AllExceptionsFilter` turns `ZodValidationException` into the contract's `ApiErrorResponse`, with `message` set to each issue's `path.join('.') + ': ' + message`, joined by `; `. Any other `HttpException` whose message is an array gets the same `; ` join.
- **Native API in `@nestjs/common` 12.6.3, checked in `node_modules`:**
  - `StandardSchemaValidationPipe` reads `metadata.schema` and skips parameters without one.
  - Its default exception factory throws `BadRequestException(messages)`. Each message is `path.join('.') + ': ' + message`; Standard Schema path segments are unwrapped to their `key`.
  - `StandardSchemaSerializerInterceptor` is `@Injectable()` with `@Inject('Reflector')`, so `APP_INTERCEPTOR` with `useClass` works.
  - The interceptor reads `@SerializeOptions({ schema })` and leaves responses without a schema, strings and streams untouched. A failed match throws a plain `Error`.
- **Contract types.** `@repo/contracts` already exports the inferred request types (`SignUpRequest`, `SignInRequest`, `ReviewRequest`, `JobListQuery`, `CreateUploadRequest`) and response types.

## Goals / Non-Goals

**Goals:**

- No `nestjs-zod`: validation and serialization come from `@nestjs/common` alone.
- Every endpoint's accepted input, error body and response stay byte-for-byte the same, except for one log-only detail under D3.
- Forgetting a schema is caught by a test, not discovered in production.

**Non-Goals:**

- Changing any schema, or adding validation to `@Param('id')`. Malformed ids answer `404` like unknown ones, a decision from an earlier change.
- OpenAPI generation.

## Decisions

### D1. Use Nest's built-in Standard Schema pipe and serializer, bound globally

`APP_PIPE` becomes `StandardSchemaValidationPipe` with default options: `transform: true` returns the schema's output, so coercion and defaults apply as they do today. `APP_INTERCEPTOR` becomes `StandardSchemaSerializerInterceptor`.

- **Alternative: keep `nestjs-zod`.** It works and is maintained, but it duplicates what the framework now ships, adds a dependency whose major versions must follow Nest's, and needs a DTO class per schema. Its remaining advantage is Swagger from DTO classes, which this project doesn't use. Nest 12's own Swagger integration reads Standard JSON Schema anyway (Zod 4.2+).
- **Alternative: a hand-written `ZodValidationPipe`**, as in Nest's pipes guide. That means more code to own, for the same result as the built-in pipe.
- **Alternative: `ValidationPipe` with class-validator.** It would duplicate the Zod contracts that `apps/web` already shares, and break the contract-first rule.

### D2. Schemas go on the decorators; the DTO classes are deleted

Requests use `@Body({ schema: SignUpRequestSchema }) body: SignUpRequest` and `@Query({ schema: JobListQuerySchema }) query: JobListQuery`. Responses use `@SerializeOptions({ schema: TokenResponseSchema })`, and handlers return the contract type (`Promise<TokenResponse>`). The three `dto/` files and the inline `SetAsideEventsResponseDto` are removed.

- **Why:** the schema and the type both come from `@repo/contracts`, and the handler shows both. A DTO class was only a carrier for the pipe, which found the schema through the parameter's runtime type. The native pipe takes the schema directly.
- **Alternative: keep thin `dto/` files** re-exporting the schemas and types under DTO names. That's an extra file per feature, and an extra name for the same thing.
- **Cost:** the parameter type and the schema are written separately, so they could drift. Both are imported from the same contract module, side by side, and typecheck catches a handler that uses fields the type lacks. The test in D4 catches a missing schema, but not a mismatched one. Review covers that, as it does for any other import.

### D3. The error body stays the same, through the existing filter

The native pipe's default exception is a `BadRequestException` with an array of `path: message` strings. The filter's existing `HttpException` branch joins arrays with `; `, producing exactly the `message` that the `ZodValidationException` branch produces today. That branch, its `nestjs-zod` and `zod` imports, and its spec case are replaced by a spec case for the native exception, which asserts the same `message`.

- **Alternative: a custom `exceptionFactory`** throwing a project exception that the filter formats. It's more code with no change in output, and the default already matches.
- **Response validation failures** (a bug: the API built a response its own contract rejects) still give `500`. Before, the filter's `HttpException` branch passed on `nestjs-zod`'s exception text. Now the native interceptor throws a plain `Error`, which the filter turns into `500 Internal server error` and logs in full. The client sees a generic message instead of schema details, which is the safer of the two. No contract or spec describes this body.

### D4. A test checks that every body and query declares a schema

With the native pipe, a `@Body()` without a schema is not validated at all, and no error says so. A new `apps/api/src/common/schemas-declared.spec.ts` reads Nest's route-argument metadata (`ROUTE_ARGS_METADATA`) for every handler of every controller in the app module. It fails if any `BODY` or `QUERY` argument has no `schema`. `@Param` is excluded on purpose (Non-Goals).

- **Alternative: rely on review and the existing 400 tests.** The 400 tests cover today's endpoints, but a new endpoint's author could forget both the schema and its 400 test. The metadata check is a few lines and covers endpoints that don't exist yet.
- **Alternative: a lint rule.** oxlint has no rule for this, and a custom plugin costs far more than one test.
- Response schemas aren't checked this way: some handlers rightly have none (HLS playlists return strings, the event stream returns an Observable). The controller specs check that responses drop undeclared fields.

## Failure modes

| Situation                                       | What happens                                                                    | What the client or UI sees                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Invalid body or query                           | The native pipe throws `BadRequestException`, and the filter joins its messages | `400` with the same `message` as today; the sign-in and upload forms show it as now |
| Extra fields in a request body                  | Stripped by the Zod object schema, as today                                     | Nothing                                                                             |
| A response doesn't match its schema (a bug)     | The interceptor throws `Error`, and the filter logs it                          | `500 Internal server error`, with no schema details (D3)                            |
| A new endpoint's `@Body`/`@Query` has no schema | `schemas-declared.spec.ts` fails in `pnpm test`                                 | Never reaches a client                                                              |

No external service, interface or IAM permission is involved, and nothing is retried.

## Risks / Trade-offs

- [The native pipe is newer than `nestjs-zod`] → It's part of `@nestjs/common` 12.x and documented in the main validation guide. The API's existing 400 tests and the e2e suite run against it before the change is done.
- [Type and schema written separately (D2)] → Both are imported from one contract module, side by side. Typecheck and review cover drift.
- [`StandardSchemaSerializerInterceptor` shares `@SerializeOptions` metadata with `ClassSerializerInterceptor`] → The API doesn't use class-transformer, so there is no conflict.
- [The same code lives in two other monorepos] → Offer the change there once this one is archived, per the root CLAUDE.md.

## Migration Plan

1. Deploy the API. There's no database, contract or client change.
2. Rollback: revert the commit, which restores `nestjs-zod` and the DTO classes.
