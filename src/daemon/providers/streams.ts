// Stream parsing helpers shared by API providers (SSE) and CLI engines (JSONL).

export interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

/** Parses Server-Sent Events from a fetch body: frames separated by a blank line, comments ignored. */
export async function* sse(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let event = "message";
  let id: string | undefined;
  let data: string[] = [];

  const parseFrame = (frame: string): SseFrame | null => {
    for (const line of frame.split("\n")) {
      const l = line.replace(/\r$/, "");
      if (!l || l.startsWith(":")) continue; // comment / keep-alive
      const colon = l.indexOf(":");
      const field = colon < 0 ? l : l.slice(0, colon);
      let val = colon < 0 ? "" : l.slice(colon + 1);
      if (val.startsWith(" ")) val = val.slice(1);
      if (field === "event") event = val;
      else if (field === "data") data.push(val);
      else if (field === "id") id = val;
    }
    if (!data.length) return null;
    const out = { event, data: data.join("\n"), id };
    event = "message";
    id = undefined;
    data = [];
    return out;
  };

  const SEP = /\r?\n\r?\n/;
  let ended = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) { ended = true; break; }
      buf += dec.decode(value, { stream: true });
      for (let m = SEP.exec(buf); m; m = SEP.exec(buf)) {
        const frame = parseFrame(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
        if (frame) yield frame;
      }
    }
    buf += dec.decode();
    if (buf.trim()) {
      const frame = parseFrame(buf);
      if (frame) yield frame;
    }
  } finally {
    if (!ended) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Splits a byte stream into complete lines (JSONL). */
export async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) yield line;
      }
    }
    buf += dec.decode();
    if (buf.trim()) yield buf.trim();
  } finally {
    reader.releaseLock();
  }
}

export async function readText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
