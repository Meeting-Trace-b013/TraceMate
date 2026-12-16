/**
 * A small server-sent-events parser (ADR 038). It reads the WHATWG text format
 * from chunks of any size: lines end in LF, CR or CRLF, a blank line ends a
 * frame, a line that starts with a colon is a comment, and several `data`
 * lines join with a newline. It keeps only what this client uses.
 */
export interface SseFrame {
  event: string;
  data: string;
}

export interface SseParser {
  /** Feeds text. Returns false when a single line grew past the limit. */
  push(chunk: string): boolean;
}

export const maxSseLineLength = 16_384;

export function createSseParser(onFrame: (frame: SseFrame) => void): SseParser {
  let pending = '';
  let sawCarriageReturn = false;
  let event = '';
  let data: string[] = [];
  let hasData = false;

  function line(text: string): void {
    if (text === '') {
      if (hasData)
        onFrame({ event: event || 'message', data: data.join('\n') });
      event = '';
      data = [];
      hasData = false;
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') {
      data.push(value);
      hasData = true;
    }
    // `id` and `retry` are not used: the client resyncs on every reconnect.
  }

  return {
    push(chunk) {
      for (const character of chunk) {
        if (character === '\n' && sawCarriageReturn) {
          // The LF of a CRLF pair. The CR already ended the line.
          sawCarriageReturn = false;
          continue;
        }
        sawCarriageReturn = character === '\r';
        if (character === '\n' || character === '\r') {
          const text = pending;
          pending = '';
          line(text);
        } else {
          pending += character;
          if (pending.length > maxSseLineLength) return false;
        }
      }
      return true;
    },
  };
}
