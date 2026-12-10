import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import { FRAME_LIMITS, FrameDecoder, encodeFrame, logFrame, parseFrame, s, type FrameEvent } from "../src/index.ts";

const utf8 = new TextEncoder();
const lines = (events: readonly FrameEvent[]) => events.flatMap((event) => (event.kind === "line" ? [event.line] : []));
const errors = (events: readonly FrameEvent[]) =>
  events.flatMap((event) => (event.kind === "error" ? [event.error.code] : []));

/** Cut `bytes` at the given offsets (any position, including inside a UTF-8 sequence). */
function cut(bytes: Uint8Array, offsets: readonly number[]): Uint8Array[] {
  const points = [...new Set(offsets.map((offset) => offset % (bytes.length + 1)))].toSorted((a, b) => a - b);
  const chunks: Uint8Array[] = [];
  let previous = 0;
  for (const point of [...points, bytes.length]) {
    chunks.push(bytes.subarray(previous, point));
    previous = point;
  }
  return chunks;
}

test("arbitrary chunk splits, including inside multi-byte UTF-8, give back the same frames", () => {
  const frame = fc.record({
    type: fc.constantFrom("ping", "hello"),
    text: fc.string({ unit: "grapheme", maxLength: 40 }),
  });
  fc.assert(
    fc.property(
      fc.array(frame, { minLength: 1, maxLength: 6 }),
      fc.array(fc.nat(), { maxLength: 12 }),
      (frames, offsets) => {
        const bytes = utf8.encode(frames.map(encodeFrame).join(""));
        const decoder = new FrameDecoder(FRAME_LIMITS.owner);
        const events = cut(bytes, offsets).flatMap((chunk) => decoder.push(chunk));
        expect(errors(events)).toEqual([]);
        expect(lines(events).map((line) => JSON.parse(line))).toEqual(frames);
      },
    ),
    { seed: 42, numRuns: 300 },
  );
});

test("encoded frames never contain a raw newline before the terminator", () => {
  const text = encodeFrame({ type: "x", note: "a\nb\r\nc" });
  expect(text.indexOf("\n")).toBe(text.length - 1);
});

describe("frame_too_large", () => {
  test.each([
    ["owner", FRAME_LIMITS.owner],
    ["tt", FRAME_LIMITS.tt],
    ["lane", FRAME_LIMITS.lane],
  ] as const)("%s limit: exactly the limit passes, limit + 1 fails", (_channel, limit) => {
    const atLimit = new Uint8Array(limit + 1).fill(0x61);
    atLimit[limit] = 0x0a;
    expect(lines(new FrameDecoder(limit).push(atLimit))[0]?.length).toBe(limit);
    const over = new Uint8Array(limit + 1).fill(0x61);
    expect(errors(new FrameDecoder(limit).push(over))).toEqual(["frame_too_large"]);
  });

  test("reported as soon as the pending line exceeds the limit; the rest is not buffered", () => {
    const decoder = new FrameDecoder(8);
    expect(decoder.push(utf8.encode("12345"))).toEqual([]);
    expect(errors(decoder.push(utf8.encode("6789")))).toEqual(["frame_too_large"]);
    expect(decoder.push(utf8.encode('{"type":"ping"}\n'))).toEqual([]);
  });
});

test("invalid UTF-8 is malformed_frame", () => {
  expect(errors(new FrameDecoder(64).push(new Uint8Array([0xc3, 0x28, 0x0a])))).toEqual(["malformed_frame"]);
});

const Frames = s.union("type", [
  s.object({ type: s.literal("ping"), nonce: s.int() }),
  s.object({ type: s.literal("set"), value: s.secret({ max: 64 }) }),
]);

describe("parseFrame", () => {
  test.each([
    ["not JSON", "{nope", "malformed_frame"],
    ["not an object", "[1]", "malformed_frame"],
    ["a string", '"ping"', "malformed_frame"],
    ["missing type", '{"nonce":1}', "malformed_frame"],
    ["non-string type", '{"type":1}', "malformed_frame"],
    ["schema failure", '{"type":"ping","nonce":"1"}', "malformed_frame"],
    ["unknown type", '{"type":"later"}', "unknown_message_type"],
  ])("%s -> %s", (_name, line, code) => {
    const parsed = parseFrame(Frames, line);
    expect(parsed.ok ? "ok" : parsed.error.code).toBe(code);
  });

  test("a valid frame decodes", () => {
    expect(parseFrame(Frames, '{"type":"ping","nonce":3,"extra":true}')).toEqual({
      ok: true,
      frame: { type: "ping", nonce: 3 },
    });
  });
});

test("logFrame replaces secret values", () => {
  const logged = logFrame(Frames, { type: "set", value: "hunter2" });
  expect(logged).toContain("[redacted]");
  expect(logged).not.toContain("hunter2");
});
