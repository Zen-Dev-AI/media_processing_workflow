/** Counters that move while FFmpeg works; which ones depends on the output. */
const COUNTERS = new Set(['frame', 'total_size', 'out_time_us']);

/**
 * Reads FFmpeg's `-progress pipe:1` output: blocks of `key=value` lines,
 * each ending in `progress=continue`, and a last one ending in
 * `progress=end` (design D12). `out_time_us` is the position reached, in
 * microseconds; `out_time_ms` holds microseconds too (an FFmpeg quirk), so it
 * is ignored.
 *
 * FFmpeg prints blocks on a timer even while it is stuck, so only blocks in
 * which a counter moved are reported (harden-media-inputs-and-heartbeats D3).
 */
export class FfmpegProgressParser {
  private buffered = '';
  private readonly counters = new Map<string, number>();
  private advanced = false;

  constructor(
    private readonly durationSeconds: number | null,
    /** Gets the percentage, or null when it can't be worked out. */
    private readonly onProgress: (percent: number | null) => void,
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
    if (COUNTERS.has(key)) {
      // `N/A` until there is a value, and for some outputs always.
      const count = Number(value);
      if (!Number.isFinite(count) || count < 0) return;
      if (count !== (this.counters.get(key) ?? 0)) this.advanced = true;
      this.counters.set(key, count);
    } else if (key === 'progress') {
      if (value === 'end') {
        this.onProgress(100);
      } else if (this.advanced) {
        this.onProgress(this.percent());
      }
      this.advanced = false;
    }
  }

  private percent(): number | null {
    const outTimeUs = this.counters.get('out_time_us');
    if (outTimeUs === undefined || !this.durationSeconds) return null;
    const percent = (outTimeUs / 1_000_000 / this.durationSeconds) * 100;
    // 100 is reported only once FFmpeg says it is done.
    return Math.min(99, Math.floor(percent));
  }
}
