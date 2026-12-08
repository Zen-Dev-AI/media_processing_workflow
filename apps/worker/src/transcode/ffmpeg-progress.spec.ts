import { FfmpegProgressParser } from './ffmpeg-progress.js';

// FFmpeg 9.1 `-nostats -progress pipe:1` output for a 20 s source: a block
// every 0.5 s ending in progress=continue, and a last block ending in
// progress=end. Field order and values as recorded in the spike (design D12).
const block = (outTimeUs: string, progress: string) =>
  [
    'frame=120',
    'fps=0.00',
    'stream_0_0_q=28.0',
    'bitrate= 980.1kbits/s',
    'total_size=600000',
    `out_time_us=${outTimeUs}`,
    `out_time_ms=${outTimeUs}`,
    'out_time=00:00:05.000000',
    'dup_frames=0',
    'drop_frames=0',
    'speed=10.1x',
    `progress=${progress}`,
    '',
  ].join('\n');

const RECORDED =
  block('N/A', 'continue') +
  block('5000000', 'continue') +
  block('10000000', 'continue') +
  block('19960000', 'continue') +
  block('20000000', 'end');

function parse(output: string, duration: number | null, chunkSize?: number) {
  const seen: number[] = [];
  const parser = new FfmpegProgressParser(duration, (p) => seen.push(p));
  if (chunkSize) {
    for (let i = 0; i < output.length; i += chunkSize) {
      parser.write(output.slice(i, i + chunkSize));
    }
  } else {
    parser.write(output);
  }
  return seen;
}

describe('FfmpegProgressParser', () => {
  it('reports the share of the duration reached, then 100 at the end', () => {
    expect(parse(RECORDED, 20)).toEqual([25, 50, 99, 100]);
  });

  it('handles lines split across chunks', () => {
    expect(parse(RECORDED, 20, 7)).toEqual([25, 50, 99, 100]);
  });

  it('handles Windows line endings', () => {
    expect(parse(RECORDED.replaceAll('\n', '\r\n'), 20)).toEqual([
      25, 50, 99, 100,
    ]);
  });

  it('reports only the end when the duration is unknown', () => {
    expect(parse(RECORDED, null)).toEqual([100]);
  });

  it('reads out_time_us, not out_time_ms', () => {
    const output = RECORDED.replace('out_time_ms=5000000', 'out_time_ms=5000');
    expect(parse(output, 20)[0]).toBe(25);
  });
});
