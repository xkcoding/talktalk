// Stdio fake: explicit environment, framing, chunking, EOF and parity with in-process (task 2.2).
import { describe, expect, test } from "bun:test";
import path from "node:path";

import { isolation } from "../index.ts";
import type { SourceRef } from "./contract.ts";
import { runScenario, SCENARIOS } from "./families.ts";
import { testIdentity, VirtualScheduler } from "./ports.ts";
import { startRun, type Run } from "./scenarios.ts";
import { emit, exit, script } from "./script.ts";
import { StdioTransport } from "./transport.ts";

const outcome = (run: Run) => ({
  events: run.log.events,
  writes: run.writes.frames(),
  failures: run.session.failures,
  results: run.results,
});

describe("INV-FAKEAGENT-001 stdio and in-process fakes are equivalent", () => {
  test.each(SCENARIOS.map((scenario) => [scenario.family, scenario] as const))(
    "%s: same events, writes, results and failures in both modes",
    async (_family, scenario) => {
      const identity = testIdentity({ connEpoch: scenario.connEpoch ?? 1 });
      const inProcess = await runScenario("in-process", scenario, identity);
      const stdio = await runScenario("stdio", scenario, identity);
      expect(outcome(stdio)).toEqual(outcome(inProcess));
      expect(stdio.log.events.length).toBeGreaterThan(0);
    },
  );

  test("the child gets only an explicit environment inside the test isolation", async () => {
    const run = await startRun("stdio", script("env", [emit("session/started", { sessionId: "s1" }), exit(0)]));
    await run.session.transport.exited;
    const transport = run.session.transport;
    if (!(transport instanceof StdioTransport)) throw new Error("expected a stdio transport");
    expect(Object.keys(transport.env).toSorted()).toEqual(["HOME", "PATH", "TMPDIR", "TT_FAKE_AGENT"]);
    expect(transport.env["HOME"]).toBe(isolation().home);
    expect(transport.env["PATH"]?.startsWith(path.join(isolation().root, "bin"))).toBe(true);
    expect(isolation().log.read()).toEqual([]);
  });
});

const offset = (source: SourceRef) => (source.kind === "journal" ? source.journalOffset : -1);

/** A stdio transport fed by hand; records agent lines and malformed input with their offsets. */
function framing() {
  const lines: [string, number][] = [];
  const malformed: [string, number][] = [];
  const transport = new StdioTransport({
    script: script("framing", []),
    scheduler: new VirtualScheduler(),
    laneId: testIdentity().laneId,
    connEpoch: 1,
    sink: {
      line: (text: string, source: SourceRef) => lines.push([text, offset(source)]),
      malformed: (detail: string, source: SourceRef) => malformed.push([detail, offset(source)]),
      exit: () => undefined,
    },
  });
  return { transport, lines, malformed };
}

describe("framing", () => {
  const unicode = script("unicode", [
    emit("session/started", { sessionId: "s1" }),
    emit("message/completed", { messageId: "m1", turnId: "t1", text: "构建完成 ✓ — naïve café" }),
    emit("plan/updated", { turnId: "t1", steps: [{ step: "检查", status: "completed" }] }),
    exit(0),
  ]);

  test.each([1, 2, 3, 7])("agent lines split into %i-byte chunks give the in-process trace", async (chunkSize) => {
    const identity = testIdentity();
    const reference = await startRun("in-process", unicode, { identity });
    const chunked = await startRun("stdio", unicode, { identity, chunkSize });
    await chunked.session.transport.exited;
    expect(chunked.log.events).toEqual(reference.log.events);
  });

  test("a frame split inside a UTF-8 character and two frames in one read keep complete order", () => {
    const { transport, lines } = framing();
    const bytes = new TextEncoder().encode('{"a":"✓"}\n{"b":1}\n{"c":2}\n');
    const cut = bytes.indexOf(0x9c); // the middle byte of "✓" (e2 9c 93)
    transport.push(bytes.subarray(0, cut));
    expect(lines).toEqual([]);
    transport.push(bytes.subarray(cut));
    expect(lines).toEqual([
      ['{"a":"✓"}', 0],
      ['{"b":1}', 1],
      ['{"c":2}', 2],
    ]);
    expect(transport.failures).toEqual([]);
  });

  test("bytes that are not UTF-8 become a protocol error at their offset, not a harness failure", () => {
    const { transport, lines, malformed } = framing();
    transport.push(new TextEncoder().encode('{"a":1}\n'));
    transport.push(Uint8Array.of(0x7b, 0xff, 0x7d, 0x0a));
    expect(lines).toEqual([['{"a":1}', 0]]);
    expect(malformed).toEqual([["frame is not valid UTF-8", 1]]);
    expect(transport.failures).toEqual([]);
  });

  test("an unterminated final line at end of stream is reported, not dropped", () => {
    const { transport, lines, malformed } = framing();
    transport.push(new TextEncoder().encode('{"a":1}\n{"b":2}'));
    transport.endOfStream();
    expect(lines).toEqual([['{"a":1}', 0]]);
    expect(malformed).toEqual([["unterminated final line at end of stream", 1]]);
  });
});
