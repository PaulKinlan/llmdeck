import { describe, expect, it } from "vitest";
import { parseSSEStream } from "../src/worker/providers/sse.js";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("parseSSEStream", () => {
  it("handles chunk boundaries, CRLF endings, comments, and multi-line data", async () => {
    const stream = streamFromChunks([
      ": keep-alive\r\nevent: update\r\n",
      "data: line1\r\ndata: line2\r",
      "\n\r\n: ignored comment\n",
      'data: {"ok":true}\n\n',
    ]);

    const events = [];
    for await (const msg of parseSSEStream(stream)) {
      events.push(msg);
    }

    expect(events).toEqual([
      { event: "update", data: "line1\nline2" },
      { event: undefined, data: '{"ok":true}' },
    ]);
  });

  it("flushes trailing event data when stream closes without final blank line", async () => {
    const stream = streamFromChunks(["event: final\ndata: hello world"]);

    const events = [];
    for await (const msg of parseSSEStream(stream)) {
      events.push(msg);
    }

    expect(events).toEqual([{ event: "final", data: "hello world" }]);
  });
});
