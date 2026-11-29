// Кадрование stdio: newline-delimited JSON (MCP) + совместимость с Content-Length.

export function encodeMessage(value) {
  return `${JSON.stringify(value)}\n`;
}

function parseFrame(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { __parseError: true };
  }
}

export class FrameDecoder {
  constructor() {
    this.buffer = '';
  }

  push(chunk) {
    this.buffer += chunk;
    const out = [];
    for (;;) {
      if (this.buffer.startsWith('Content-Length:')) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) break;
        const match = /Content-Length:\s*(\d+)/i.exec(this.buffer.slice(0, headerEnd));
        const length = Number(match?.[1]);
        if (!Number.isInteger(length) || length < 0) {
          this.buffer = this.buffer.slice(headerEnd + 4);
          out.push({ __parseError: true });
          continue;
        }
        if (this.buffer.length < headerEnd + 4 + length) break;
        const body = this.buffer.slice(headerEnd + 4, headerEnd + 4 + length);
        this.buffer = this.buffer.slice(headerEnd + 4 + length);
        out.push(parseFrame(body));
        continue;
      }
      const nl = this.buffer.indexOf('\n');
      if (nl < 0) break;
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      out.push(parseFrame(line));
    }
    return out;
  }
}
