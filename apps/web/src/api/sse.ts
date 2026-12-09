// A server-sent events parser for streams read with fetch (add-live-job-updates
// design D9): EventSource cannot send the bearer header. It follows the
// event-stream format of the HTML standard, minus what this app does not use
// (`id` and `retry` are ignored).

export interface SseMessage {
  /** The `event:` field, or `message` when there is none. */
  event: string;
  /** The `data:` lines, joined with `\n`. */
  data: string;
}

/**
 * Feed it decoded text in whatever chunks arrive; it returns the messages
 * each chunk completes. Lines may end in `\n`, `\r\n` or `\r`, and a chunk
 * may end in the middle of a line or between `\r` and `\n`.
 */
export class SseParser {
  private buffer = '';
  private event = '';
  private data: string[] = [];
  /** The previous chunk ended in `\r`: a leading `\n` belongs to it. */
  private afterCarriageReturn = false;

  push(chunk: string): SseMessage[] {
    let text = chunk;
    if (this.afterCarriageReturn && text.startsWith('\n')) {
      text = text.slice(1);
    }
    this.afterCarriageReturn = false;
    this.buffer += text;

    const messages: SseMessage[] = [];
    let match: RegExpExecArray | null;
    const lineEnd = /\r\n|\r|\n/g;
    let start = 0;
    while ((match = lineEnd.exec(this.buffer)) !== null) {
      // A lone `\r` at the very end may be the first half of `\r\n`.
      if (match[0] === '\r' && match.index === this.buffer.length - 1) {
        this.afterCarriageReturn = true;
      }
      const message = this.line(this.buffer.slice(start, match.index));
      if (message) messages.push(message);
      start = lineEnd.lastIndex;
    }
    this.buffer = this.buffer.slice(start);
    return messages;
  }

  private line(line: string): SseMessage | undefined {
    if (line === '') {
      return this.dispatch();
    }
    if (line.startsWith(':')) {
      return undefined; // a comment, such as the heartbeat
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
    return undefined;
  }

  private dispatch(): SseMessage | undefined {
    const message =
      this.data.length > 0
        ? { event: this.event || 'message', data: this.data.join('\n') }
        : undefined;
    this.event = '';
    this.data = [];
    return message;
  }
}
