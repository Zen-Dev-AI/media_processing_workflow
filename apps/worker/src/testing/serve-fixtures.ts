import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';

// Test-only: FFmpeg tools read sources through signed URLs, so the tests
// serve the fixtures over HTTP too.
export const FIXTURES = new URL(
  '../../../../test-fixtures/media/',
  import.meta.url,
);

export interface ServeOptions {
  /** Files to serve besides the fixtures, by name. */
  files?: Map<string, Buffer>;
  /**
   * Content types by name. S3 sends the one the upload declared, and FFmpeg
   * recognises an HLS playlist without an `.m3u8` name only by it.
   */
  contentTypes?: Map<string, string>;
  /** Gets the name of every file requested. */
  onRequest?: (name: string) => void;
}

/** Serves test-fixtures/media, with byte ranges as S3 does. */
export function serveFixtures({
  files,
  contentTypes,
  onRequest,
}: ServeOptions = {}): Promise<Server> {
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0]?.slice(1) ?? '';
    onRequest?.(name);
    const contentType = contentTypes?.get(name);
    if (contentType) res.setHeader('Content-Type', contentType);
    const extra = files?.get(name);
    (extra ? Promise.resolve(extra) : readFile(new URL(name, FIXTURES))).then(
      (body) => {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) {
          res.writeHead(200, {
            'Content-Length': body.length,
            'Accept-Ranges': 'bytes',
          });
          res.end(body);
          return;
        }
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : body.length - 1;
        res.writeHead(206, {
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${body.length}`,
          'Accept-Ranges': 'bytes',
        });
        res.end(body.subarray(start, end + 1));
      },
      () => {
        res.writeHead(404).end();
      },
    );
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  );
}
