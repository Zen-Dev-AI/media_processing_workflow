import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';

// Test-only: FFmpeg tools read sources through signed URLs, so the tests
// serve the fixtures over HTTP too.
export const FIXTURES = new URL(
  '../../../../test-fixtures/media/',
  import.meta.url,
);

/** Serves test-fixtures/media, with byte ranges as S3 does. */
export function serveFixtures(): Promise<Server> {
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0]?.slice(1) ?? '';
    readFile(new URL(name, FIXTURES)).then(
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
