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
  const seen: (number | null)[] = [];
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
    expect(parse(RECORDED, 20)).toEqual([null, 25, 50, 99, 100]);
  });

  it('handles lines split across chunks', () => {
    expect(parse(RECORDED, 20, 7)).toEqual([null, 25, 50, 99, 100]);
  });

  it('handles Windows line endings', () => {
    expect(parse(RECORDED.replaceAll('\n', '\r\n'), 20)).toEqual([
      null,
      25,
      50,
      99,
      100,
    ]);
  });

  it('reports that it advances, without a percentage, when the duration is unknown', () => {
    expect(parse(RECORDED, null)).toEqual([null, null, null, null, 100]);
  });

  it('reports nothing for blocks that have not moved', () => {
    // As recorded from a stuck FFmpeg 7.1: the same block every 0.5 s.
    const stuck = block('5000000', 'continue').repeat(5);
    expect(parse(stuck, 20)).toEqual([25]);
    expect(parse(stuck, null)).toEqual([null]);
  });

  it('does not count the blocks printed before the first frame', () => {
    const starting =
      'frame=0\ntotal_size=0\nout_time_us=N/A\nprogress=continue\n';
    expect(parse(starting.repeat(3), null)).toEqual([]);
  });

  it('counts frames when there is no position or size, as for HLS', () => {
    const frame = (n: number) =>
      `frame=${n}\ntotal_size=N/A\nout_time_us=N/A\nprogress=continue\n`;
    expect(parse(frame(10) + frame(10) + frame(20), 20)).toEqual([null, null]);
  });

  it('reads out_time_us, not out_time_ms', () => {
    const output = RECORDED.replace('out_time_ms=5000000', 'out_time_ms=5000');
    expect(parse(output, 20)[1]).toBe(25);
  });
});
