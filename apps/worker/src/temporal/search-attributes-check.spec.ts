import type { Client } from '@temporalio/client';
import { vi } from 'vitest';
import { assertSearchAttributesRegistered } from './search-attributes-check.js';

/** What the client throws: the gRPC error is the cause. */
function serviceError(code: number, details: string): Error {
  return new Error('Failed to count workflows', {
    cause: Object.assign(new Error(details), {
      code,
      details,
      metadata: {},
    }),
  });
}

function clientWith(count: (query: string) => Promise<unknown>): Client {
  return {
    options: { namespace: 'media' },
    workflow: { count: vi.fn(count) },
  } as unknown as Client;
}

describe('assertSearchAttributesRegistered', () => {
  it('passes when the server accepts every attribute', async () => {
    const client = clientWith(async () => ({ count: 0 }));

    await expect(
      assertSearchAttributesRegistered(client),
    ).resolves.toBeUndefined();
    expect(client.workflow.count).toHaveBeenCalledTimes(6);
  });

  it('names every attribute the server refuses, with its type', async () => {
    const client = clientWith(async (query) => {
      if (/^(JobStatus|SourceHeight) /.test(query)) {
        throw serviceError(3, 'invalid search attribute');
      }
    });

    await expect(assertSearchAttributesRegistered(client)).rejects.toThrow(
      /namespace "media" .*: JobStatus \(Keyword\), SourceHeight \(Int\)\. Register/,
    );
  });

  it('passes on other errors instead of blaming the registration', async () => {
    // 14: UNAVAILABLE.
    const client = clientWith(async () => {
      throw serviceError(14, 'connection refused');
    });

    await expect(assertSearchAttributesRegistered(client)).rejects.toThrow(
      'Failed to count workflows',
    );
  });
});
