import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  removeStaleWorkDirs,
  STALE_WORK_DIR_MS,
  withWorkDir,
  WORK_ROOT,
} from './work-dir.js';

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

describe('withWorkDir', () => {
  let jobId: string;
  let jobDir: string;

  beforeEach(() => {
    jobId = randomUUID();
    jobDir = join(WORK_ROOT, jobId);
  });

  afterEach(async () => {
    await rm(jobDir, { recursive: true, force: true });
  });

  it("removes the job's folder with its last attempt", async () => {
    await withWorkDir(jobId, 'preview', 1, async (dir) => {
      await writeFile(join(dir, 'source'), 'bytes');
    });

    expect(await exists(jobDir)).toBe(false);
  });

  it('keeps the job folder while another step is using it', async () => {
    await withWorkDir(jobId, 'preview', 1, async (previewDir) => {
      await withWorkDir(jobId, 'thumbnail', 1, async () => {});
      expect(await readdir(jobDir)).toEqual(['preview-1']);
      expect(await exists(previewDir)).toBe(true);
    });

    expect(await exists(jobDir)).toBe(false);
  });

  it("removes what the step's crashed attempts left, not other steps' files", async () => {
    for (const name of ['preview-1', 'preview-2', 'hls_360p-1']) {
      await mkdir(join(jobDir, name), { recursive: true });
      await writeFile(join(jobDir, name, 'source'), 'partial');
    }

    await withWorkDir(jobId, 'preview', 3, async () => {
      expect((await readdir(jobDir)).sort()).toEqual([
        'hls_360p-1',
        'preview-3',
      ]);
    });

    expect(await readdir(jobDir)).toEqual(['hls_360p-1']);
  });

  it('cleans up and rethrows when the work fails', async () => {
    await expect(
      withWorkDir(jobId, 'preview', 1, async () => {
        throw new Error('ffmpeg failed');
      }),
    ).rejects.toThrow('ffmpeg failed');

    expect(await exists(jobDir)).toBe(false);
  });
});

describe('removeStaleWorkDirs', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'work-dir-spec-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('removes only folders too old to have a live attempt', async () => {
    const now = Date.now();
    for (const [name, age] of [
      ['stale', STALE_WORK_DIR_MS + 60_000],
      ['recent', STALE_WORK_DIR_MS - 60_000],
    ] as const) {
      await mkdir(join(root, name, 'preview-1'), { recursive: true });
      await writeFile(join(root, name, 'preview-1', 'source'), 'partial');
      const time = new Date(now - age);
      await utimes(join(root, name), time, time);
    }

    expect(await removeStaleWorkDirs(root, now)).toBe(1);
    expect(await readdir(root)).toEqual(['recent']);
  });

  it('does nothing when no job has run on this machine', async () => {
    expect(await removeStaleWorkDirs(join(root, 'missing'))).toBe(0);
  });
});
