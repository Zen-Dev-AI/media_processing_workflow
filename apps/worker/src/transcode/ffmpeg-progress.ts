/**
 * Reads FFmpeg's `-progress pipe:1` output: blocks of `key=value` lines,
 * each ending in `progress=continue`, and a last one ending in
 * `progress=end` (design D12). `out_time_us` is the position reached, in
 * microseconds; `out_time_ms` holds microseconds too (an FFmpeg quirk), so it
 * is ignored.
 */
export class FfmpegProgressParser {
  private buffered = '';
  private outTimeUs: number | null = null;

  constructor(
    private readonly durationSeconds: number | null,
    private readonly onProgress: (percent: number) => void,
  ) {}

  /** Feed stdout as it arrives; chunks may split lines anywhere. */
  write(chunk: string): void {
    this.buffered += chunk;
    const lines = this.buffered.split(/\r?\n/);
    this.buffered = lines.pop() ?? '';
    for (const line of lines) this.line(line.trim());
  }

  private line(line: string): void {
    const eq = line.indexOf('=');
    if (eq < 0) return;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (key === 'out_time_us') {
      const us = Number(value);
      this.outTimeUs = Number.isFinite(us) && us >= 0 ? us : this.outTimeUs;
    } else if (key === 'progress') {
      if (value === 'end') {
        this.onProgress(100);
      } else if (this.outTimeUs !== null && this.durationSeconds) {
        const percent =
          (this.outTimeUs / 1_000_000 / this.durationSeconds) * 100;
        // 100 is reported only once FFmpeg says it is done.
        this.onProgress(Math.min(99, Math.max(0, Math.floor(percent))));
      }
    }
  }
}
