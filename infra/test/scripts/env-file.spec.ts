import { updateEnvContent } from '../../scripts/env-file.js';

const MARKER = 'Managed by test';

describe('updateEnvContent', () => {
  it('replaces managed keys in place and keeps everything else', () => {
    const before = [
      '# Database',
      'DATABASE_URL=postgresql://localhost/app_db',
      '',
      '# AWS',
      'INGEST_BUCKET=ingest',
      'AWS_REGION=eu-west-1',
      'FFPROBE_PATH=ffprobe',
      '',
    ].join('\n');

    expect(
      updateEnvContent(
        before,
        { INGEST_BUCKET: 'dev-ingest', AWS_REGION: 'us-east-1' },
        MARKER,
      ),
    ).toBe(
      [
        '# Database',
        'DATABASE_URL=postgresql://localhost/app_db',
        '',
        '# AWS',
        'INGEST_BUCKET=dev-ingest',
        'AWS_REGION=us-east-1',
        'FFPROBE_PATH=ffprobe',
        '',
      ].join('\n'),
    );
  });

  it('appends missing keys under the marker comment', () => {
    expect(
      updateEnvContent(
        'NODE_ENV=development\n',
        { AWS_ROLE_ARN: 'arn:role', AWS_PROFILE: 'default' },
        MARKER,
      ),
    ).toBe(
      [
        'NODE_ENV=development',
        '',
        `# ${MARKER}`,
        'AWS_ROLE_ARN=arn:role',
        'AWS_PROFILE=default',
        '',
      ].join('\n'),
    );
  });

  it('leaves commented-out keys and keys with similar names alone', () => {
    const before =
      '# INGEST_BUCKET=old\nINGEST_BUCKET_OLD=x\nINGEST_BUCKET=a\n';

    expect(updateEnvContent(before, { INGEST_BUCKET: 'b' }, MARKER)).toBe(
      '# INGEST_BUCKET=old\nINGEST_BUCKET_OLD=x\nINGEST_BUCKET=b\n',
    );
  });

  it('replaces every occurrence of a duplicated key', () => {
    expect(updateEnvContent('A=1\nB=2\nA=3\n', { A: 'new' }, MARKER)).toBe(
      'A=new\nB=2\nA=new\n',
    );
  });

  it('keeps Windows line endings', () => {
    expect(updateEnvContent('A=1\r\nB=2\r\n', { A: 'x', C: 'y' }, MARKER)).toBe(
      `A=x\r\nB=2\r\n\r\n# ${MARKER}\r\nC=y\r\n`,
    );
  });

  it('is idempotent', () => {
    const once = updateEnvContent('A=1\n', { A: 'x', B: 'y' }, MARKER);

    expect(updateEnvContent(once, { A: 'x', B: 'y' }, MARKER)).toBe(once);
  });

  it('writes only the managed keys into an empty file', () => {
    expect(updateEnvContent('', { A: 'x' }, MARKER)).toBe(`# ${MARKER}\nA=x\n`);
  });
});
