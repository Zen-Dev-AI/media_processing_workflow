import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { ApiErrorResponseSchema } from '@repo/contracts/errors';
import { vi } from 'vitest';
import { z } from 'zod';
import {
  AllExceptionsFilter,
  UNAVAILABLE_MESSAGE,
} from './all-exceptions.filter.js';

function createMockHost(requestId?: string) {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const getHeader = vi.fn(() => requestId);

  const host = {
    switchToHttp: () => ({
      getRequest: () => ({
        id: requestId,
        method: 'POST',
        url: '/uploads',
      }),
      getResponse: () => ({
        status,
        getHeader,
      }),
    }),
  } as unknown as ArgumentsHost;

  return { host, status, json };
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('formats HttpException into ApiErrorResponse with requestId', () => {
    const { host, status, json } = createMockHost('req-123');

    filter.catch(new BadRequestException('Invalid input'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const payload = ApiErrorResponseSchema.parse(json.mock.calls[0]?.[0]);
    expect(payload.statusCode).toBe(400);
    expect(payload.message).toBe('Invalid input');
    expect(payload.requestId).toBe('req-123');
  });

  it("formats the validation pipe's issues as `path: message`, joined by `; `", async () => {
    const { host, status, json } = createMockHost('req-zod');
    const schema = z.object({
      title: z.string().min(1),
      file: z.object({ size: z.number().positive() }),
    });
    const input = { title: '', file: { size: 0 } };
    const parsed = schema.safeParse(input);
    if (parsed.success) {
      throw new Error('Expected schema parse to fail');
    }
    // The message format the API sent before this pipe, which must not change.
    const expected = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    const error: unknown = await new StandardSchemaValidationPipe()
      .transform(input, { type: 'body', schema })
      .catch((e: unknown) => e);

    filter.catch(error, host);

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const payload = ApiErrorResponseSchema.parse(json.mock.calls[0]?.[0]);
    expect(payload.message).toBe(expected);
    expect(payload.message).toContain('file.size: ');
    expect(payload.requestId).toBe('req-zod');
  });

  /** An error as Drizzle throws it: the driver's error is the cause. */
  function queryError(code: string): Error {
    return new Error('Failed query: select "id" from "users"', {
      cause: Object.assign(new Error('driver error'), { code }),
    });
  }

  it.each(['ECONNREFUSED', 'CONNECTION_CLOSED', '57P01'])(
    'answers 503 when the database cannot be reached (%s)',
    (code) => {
      const { host, status, json } = createMockHost('req-503');

      filter.catch(queryError(code), host);

      expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
      const payload = ApiErrorResponseSchema.parse(json.mock.calls[0]?.[0]);
      expect(payload.statusCode).toBe(503);
      expect(payload.message).toBe(UNAVAILABLE_MESSAGE);
    },
  );

  it('still answers 500 when the database refuses the query itself', () => {
    const { host, status } = createMockHost('req-500');

    // 42P01: undefined table.
    filter.catch(queryError('42P01'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
  });

  it('masks unknown errors as 500 Internal server error', () => {
    const { host, status, json } = createMockHost('req-500');

    filter.catch(new Error('sensitive db stack trace'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const payload = ApiErrorResponseSchema.parse(json.mock.calls[0]?.[0]);
    expect(payload.statusCode).toBe(500);
    expect(payload.message).toBe('Internal server error');
    expect(payload.requestId).toBe('req-500');
  });
});
