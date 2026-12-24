import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  type PutObjectCommandInput,
  type S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { TransferOptions } from './media-storage.js';

/** How much is handed to the connection, and so reported, at a time. */
const CHUNK_BYTES = 64 * 1024;

/**
 * Uploads a local file, as a multipart upload when it is over one part
 * (5 MiB). `Upload` alone reports progress once per finished part and leaves
 * requests in flight running when aborted; here `onData` follows the bytes
 * and `signal` ends the requests too (harden-media-inputs-and-heartbeats D4).
 */
export async function uploadFile(
  s3: S3Client,
  path: string,
  params: Omit<PutObjectCommandInput, 'Body'>,
  { signal, onData }: TransferOptions = {},
): Promise<void> {
  // One controller per upload: Upload assigns `signal.onabort`, so uploads
  // sharing a signal would replace each other's handler.
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });

  const body = createReadStream(path);
  try {
    await new Upload({
      client: trackedClient(s3, controller.signal, onData),
      params: { ...params, Body: body },
      abortController: controller,
    }).done();
  } finally {
    signal?.removeEventListener('abort', abort);
    body.destroy();
  }
}

/** `s3`, with every command sent through it tracked and abortable. */
function trackedClient(
  s3: S3Client,
  abortSignal: AbortSignal,
  onData: TransferOptions['onData'],
): S3Client {
  const send = (command: Parameters<S3Client['send']>[0]) => {
    if (onData) trackBody(command, onData);
    // The cleanup of an aborted upload must still be sent.
    return command instanceof AbortMultipartUploadCommand
      ? s3.send(command)
      : s3.send(command, { abortSignal });
  };
  return Object.create(s3, { send: { value: send } }) as S3Client;
}

/**
 * Sends the command's body in chunks, reporting each one the connection has
 * taken. The `deserialize` step runs once per attempt, after the request is
 * signed, so the bytes are the signed ones and a retry sends them all again.
 */
function trackBody(
  command: Parameters<S3Client['send']>[0],
  onData: (bytes: number) => void,
): void {
  command.middlewareStack.add(
    (next) => (args) => {
      const request = args.request as { body?: unknown };
      if (!(request.body instanceof Uint8Array)) return next(args);
      const tracked = Object.assign(
        Object.create(Object.getPrototypeOf(request) as object) as object,
        request,
        {
          body: Readable.from(chunks(request.body, onData), {
            objectMode: false,
            highWaterMark: CHUNK_BYTES,
          }),
        },
      );
      return next({ ...args, request: tracked });
    },
    { step: 'deserialize', name: 'trackUploadedBytes', priority: 'low' },
  );
}

function* chunks(
  body: Uint8Array,
  onData: (bytes: number) => void,
): Generator<Uint8Array> {
  for (let i = 0; i < body.length; i += CHUNK_BYTES) {
    const chunk = body.subarray(i, i + CHUNK_BYTES);
    yield chunk;
    onData(chunk.length);
  }
}
