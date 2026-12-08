import { decodeS3EventKey, parseS3Message } from './s3-event.js';

function event(
  records: { eventName?: string; bucket?: string; key: string }[],
): string {
  return JSON.stringify({
    Records: records.map((r) => ({
      eventVersion: '2.6',
      eventSource: 'aws:s3',
      eventName: r.eventName ?? 'ObjectCreated:Post',
      s3: {
        bucket: { name: r.bucket ?? 'ingest', arn: 'arn:aws:s3:::ingest' },
        object: { key: r.key, size: 10_604, eTag: 'abc' },
      },
    })),
  });
}

describe('parseS3Message', () => {
  it('returns object-created records with bucket and key', () => {
    expect(
      parseS3Message(
        event([{ key: 'uploads/0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b' }]),
      ),
    ).toEqual({
      kind: 'objects-created',
      records: [
        {
          bucket: 'ingest',
          key: 'uploads/0b9f2c3e-6d1a-4f6b-9a7e-2c4d5e6f7a8b',
        },
      ],
    });
  });

  it('decodes URL-encoded keys, including + for spaces', () => {
    const parsed = parseS3Message(
      event([{ key: 'uploads/my+clip+%C3%BC%2B1.mp4' }]),
    );

    expect(parsed).toEqual({
      kind: 'objects-created',
      records: [{ bucket: 'ingest', key: 'uploads/my clip ü+1.mp4' }],
    });
  });

  it('keeps only ObjectCreated records', () => {
    const parsed = parseS3Message(
      event([
        { eventName: 'ObjectRemoved:Delete', key: 'uploads/a' },
        { eventName: 'ObjectCreated:Put', key: 'uploads/b' },
      ]),
    );

    expect(parsed).toEqual({
      kind: 'objects-created',
      records: [{ bucket: 'ingest', key: 'uploads/b' }],
    });
  });

  it('recognises the s3:TestEvent sent when notifications are configured', () => {
    const body = JSON.stringify({
      Service: 'Amazon S3',
      Event: 's3:TestEvent',
      Time: '2026-12-08T17:44:58.815Z',
      Bucket: 'ingest',
    });

    expect(parseS3Message(body)).toEqual({ kind: 'test-event' });
  });

  it.each([
    ['not JSON', 'hello'],
    ['JSON that is not an S3 event', '{"foo":1}'],
    [
      'records with a missing key',
      '{"Records":[{"eventName":"ObjectCreated:Put","s3":{"bucket":{"name":"ingest"},"object":{}}}]}',
    ],
    ['an empty body', ''],
  ])('reports %s as invalid', (_name, body) => {
    expect(parseS3Message(body).kind).toBe('invalid');
  });
});

describe('decodeS3EventKey', () => {
  it('leaves a malformed escape as it is', () => {
    expect(decodeS3EventKey('uploads/%E0%A4%A')).toBe('uploads/%E0%A4%A');
  });
});
