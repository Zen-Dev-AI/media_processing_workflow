import { mkdir, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Holds `<job id>/<step>-<attempt>` folders; other workers may share it. */
export const WORK_ROOT = join(tmpdir(), 'media-worker');

/**
 * A job folder untouched for this long has no live attempt in it: starting
 * an attempt changes the job folder, and no attempt may run longer than the
 * transcodes' 60 minutes (`startToCloseTimeout`).
 */
export const STALE_WORK_DIR_MS = 2 * 60 * 60 * 1_000;

/**
 * Runs `work` in a fresh folder for this attempt and removes it afterwards,
 * along with the job's folder once no other step is using it.
 */
export async function withWorkDir(
  jobId: string,
  step: string,
  attempt: number,
  work: (dir: string) => Promise<void>,
): Promise<void> {
  const jobDir = join(WORK_ROOT, jobId);
  // Earlier attempts leave their files behind when their worker crashed.
  // Best effort: one that is only cut off from Temporal may still hold them.
  for (let earlier = 1; earlier < attempt; earlier++) {
    await removeQuietly(join(jobDir, `${step}-${earlier}`));
  }
  const dir = join(jobDir, `${step}-${attempt}`);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  try {
    await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
    // Only removes an empty folder, so it fails while other steps run.
    await rmdir(jobDir).catch(() => {});
  }
}

/**
 * Removes job folders that crashed workers left behind, and returns how many.
 * Never touches a folder that a live attempt, here or in another worker on
 * this machine, could be using.
 */
export async function removeStaleWorkDirs(
  root = WORK_ROOT,
  now = Date.now(),
): Promise<number> {
  const names = await readdir(root).catch(() => []);
  let removed = 0;
  for (const name of names) {
    const dir = join(root, name);
    const info = await stat(dir).catch(() => undefined);
    if (
      info?.isDirectory() &&
      now - info.mtimeMs > STALE_WORK_DIR_MS &&
      (await removeQuietly(dir))
    ) {
      removed++;
    }
  }
  return removed;
}

async function removeQuietly(dir: string): Promise<boolean> {
  try {
    await rm(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
