export interface ParsedSSEMessage {
  event?: string;
  data: string;
}

/**
 * Streaming Server-Sent Events (SSE) parser handling chunk boundaries,
 * CRLF/LF line endings, comments, and multi-line data frames.
 */
export async function* parseSSEStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ParsedSSEMessage> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flush = (): ParsedSSEMessage | null => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return null;
    }
    const msg: ParsedSSEMessage = {
      event: currentEvent,
      data: dataLines.join("\n"),
    };
    currentEvent = undefined;
    dataLines = [];
    return msg;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (line === "") {
          const msg = flush();
          if (msg) yield msg;
          continue;
        }
        if (line.startsWith(":")) {
          // SSE comment / keep-alive
          continue;
        }
        const colonIdx = line.indexOf(":");
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let fieldValue = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
        if (fieldValue.startsWith(" ")) {
          fieldValue = fieldValue.slice(1);
        }

        if (field === "event") {
          currentEvent = fieldValue;
        } else if (field === "data") {
          dataLines.push(fieldValue);
        }
      }
    }

    // Flush trailing bytes in decoder and remaining buffer
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const lines = buffer.split(/\r?\n/);
      for (const line of lines) {
        if (line === "") {
          const msg = flush();
          if (msg) yield msg;
        } else if (line.startsWith("data:")) {
          const v = line.slice(5);
          dataLines.push(v.startsWith(" ") ? v.slice(1) : v);
        } else if (line.startsWith("event:")) {
          const v = line.slice(6);
          currentEvent = v.startsWith(" ") ? v.slice(1) : v;
        }
      }
    }

    const trailing = flush();
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}
