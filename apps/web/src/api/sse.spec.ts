import { describe, expect, it } from 'vitest';
import { SseParser } from './sse';

function parseAll(...chunks: string[]) {
  const parser = new SseParser();
  return chunks.flatMap((chunk) => parser.push(chunk));
}

describe('SseParser', () => {
  it('parses a named event with JSON data', () => {
    expect(parseAll('event: job-changed\ndata: {"jobId":"a"}\n\n')).toEqual([
      { event: 'job-changed', data: '{"jobId":"a"}' },
    ]);
  });

  it('names an event without an event field "message"', () => {
    expect(parseAll('data: hi\n\n')).toEqual([
      { event: 'message', data: 'hi' },
    ]);
  });

  it('joins multi-line data with newlines', () => {
    expect(parseAll('data: one\ndata: two\n\n')).toEqual([
      { event: 'message', data: 'one\ntwo' },
    ]);
  });

  it('ignores comments (the heartbeat), retry and id lines', () => {
    expect(
      parseAll(': heartbeat\n\nretry: 1000\n\nid: 7\ndata: x\n\n'),
    ).toEqual([{ event: 'message', data: 'x' }]);
  });

  it('dispatches nothing for an event with no data', () => {
    expect(parseAll('event: resync\n\n')).toEqual([]);
  });

  it('keeps only the one space after the colon', () => {
    expect(parseAll('data:no-space\n\ndata:  two\n\n')).toEqual([
      { event: 'message', data: 'no-space' },
      { event: 'message', data: ' two' },
    ]);
  });

  it('handles events split across chunks at any point', () => {
    const text =
      'event: job-changed\ndata: {"jobId":"a"}\n\nevent: resync\ndata: {}\n\n';
    const expected = [
      { event: 'job-changed', data: '{"jobId":"a"}' },
      { event: 'resync', data: '{}' },
    ];
    for (let cut = 1; cut < text.length; cut++) {
      expect(parseAll(text.slice(0, cut), text.slice(cut))).toEqual(expected);
    }
  });

  it('accepts \r\n and \r line endings, even split between chunks', () => {
    expect(parseAll('data: a\r\n\r\ndata: b\r\rdata: c\r', '\n\r\n')).toEqual([
      { event: 'message', data: 'a' },
      { event: 'message', data: 'b' },
      { event: 'message', data: 'c' },
    ]);
  });

  it('keeps an unfinished event for the next chunk', () => {
    const parser = new SseParser();
    expect(parser.push('event: job-changed\ndata: {}')).toEqual([]);
    expect(parser.push('\n\n')).toEqual([{ event: 'job-changed', data: '{}' }]);
  });
});
