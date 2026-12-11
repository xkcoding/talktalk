// Versioned NDJSON replay, strict exhaustion and explicit record mode (task 2.3).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isolation } from "../index.ts";
import { confinedSink, recordFixture, syntheticScanner, type RecordInput } from "./record.ts";
import { checkReplay, FixtureError, loadFixture, replay, type Fixture } from "./replay.ts";

const FIXTURES = path.join(import.meta.dir, "fixtures");
const fixtureFiles = readdirSync(FIXTURES).filter(
  (file) => /^[a-z0-9-.]+\.ndjson$/.test(file) && !file.includes(".expected."),
);
const lifecycle = path.join(FIXTURES, "fake-lifecycle-1.0.0.ndjson");
const tempDir = () => mkdtempSync(path.join(isolation().tmp, "fixtures-"));
const readLines = (file: string) => readFileSync(file, "utf8").trimEnd().split("\n");
const source = (): Fixture => loadFixture(lifecycle);
const toRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};

/** Writes a variant of the lifecycle fixture (and its expectation) under `name` in a temp dir. */
function variant(name: string, edit: (lines: string[]) => string[], expected?: (lines: string[]) => string[]): string {
  const dir = tempDir();
  writeFileSync(path.join(dir, name), `${edit(readLines(lifecycle)).join("\n")}\n`);
  const expectation = readLines(lifecycle.replace(".ndjson", ".expected.ndjson"));
  writeFileSync(
    path.join(dir, name.replace(".ndjson", ".expected.ndjson")),
    `${(expected ?? ((x) => x))(expectation).join("\n")}\n`,
  );
  return path.join(dir, name);
}
const patch =
  (index: number, change: (record: Record<string, unknown>) => Record<string, unknown>) => (lines: string[]) =>
    lines.map((line, at) => (at === index ? JSON.stringify(change(toRecord(JSON.parse(line)))) : line));
const failure = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    return error instanceof FixtureError ? `${error.code}|${error.message}` : `other|${String(error)}`;
  }
  return "none";
};

describe("INV-FAKEAGENT-002 versioned fixtures replay strictly", () => {
  test("the fixture set covers the scenario families", () => {
    expect(fixtureFiles.toSorted()).toEqual([
      "fake-interrupt-1.0.0.ndjson",
      "fake-lifecycle-1.0.0.ndjson",
      "fake-malformed-1.0.0.ndjson",
      "fake-resume-1.0.0.ndjson",
    ]);
  });

  test.each(
    fixtureFiles.flatMap(
      (file) =>
        [
          [file, "in-process", 0],
          [file, "stdio", 0],
          [file, "stdio", 5],
        ] as const,
    ),
  )("%s replays in %s mode (chunk %i) with every expectation met", async (file, mode, chunkSize) => {
    const fixture = loadFixture(path.join(FIXTURES, file));
    const result = await replay(fixture, mode, chunkSize > 0 ? { chunkSize } : {});
    expect(checkReplay(fixture, result)).toEqual([]);
    expect(result.events.length).toBe(fixture.expected.length);
  });

  const invalid: [string, string, (lines: string[]) => string[]][] = [
    ["format version", "fake-lifecycle-1.0.0.ndjson", patch(0, (m) => ({ ...m, formatVersion: 2 }))],
    ["name not matching the manifest", "fake-other-1.0.0.ndjson", (lines) => lines],
    ["ordinal order", "fake-lifecycle-1.0.0.ndjson", patch(2, (r) => ({ ...r, ordinal: 1 }))],
    ["unknown direction", "fake-lifecycle-1.0.0.ndjson", patch(1, (r) => ({ ...r, direction: "sideways" }))],
    ["second connection epoch", "fake-lifecycle-1.0.0.ndjson", patch(3, (r) => ({ ...r, connEpoch: 2 }))],
    ["missing frame", "fake-lifecycle-1.0.0.ndjson", patch(1, ({ frame: _frame, ...r }) => r)],
    [
      "unknown control",
      "fake-lifecycle-1.0.0.ndjson",
      patch(1, ({ frame: _frame, ...r }) => ({ ...r, direction: "control", control: { kind: "teleport" } })),
    ],
    [
      "malformed JSON",
      "fake-lifecycle-1.0.0.ndjson",
      (lines) => [...lines.slice(0, 2), '{"ordinal": 99, "build it', ...lines.slice(2)],
    ],
  ];
  test.each(invalid)("%s is fixture_invalid and the message echoes no content", (_name, file, edit) => {
    const result = failure(() => loadFixture(variant(file, edit)));
    expect(result.startsWith("fixture_invalid|")).toBe(true);
    expect(result).not.toContain("build it");
  });

  test("a missing fixture or expectation fails and creates nothing", () => {
    const dir = tempDir();
    expect(failure(() => loadFixture(path.join(dir, "fake-absent-1.0.0.ndjson")))).toStartWith("fixture_missing|");
    writeFileSync(path.join(dir, "fake-lone-1.0.0.ndjson"), readFileSync(lifecycle));
    expect(failure(() => loadFixture(path.join(dir, "fake-lone-1.0.0.ndjson")))).toStartWith("fixture_missing|");
    expect(readdirSync(dir)).toEqual(["fake-lone-1.0.0.ndjson"]);
  });

  test("an outbound line the agent did not expect fails the replay", async () => {
    const file = variant(
      "fake-lifecycle-1.0.0.ndjson",
      patch(2, (r) => ({
        ...r,
        frame: { id: 1, method: "turn/start", params: { input: { text: "build it" }, extra: true } },
      })),
    );
    const fixture = loadFixture(file);
    const problems = checkReplay(fixture, await replay(fixture, "in-process"));
    expect(problems).toContain("agent side: outbound_mismatch");
    expect(problems).toContain("outbound lines differ from client-to-agent records");
  });

  test("an unmet client record is reported as an unfinished script", async () => {
    const unmet = {
      ordinal: 99,
      direction: "client-to-agent",
      connEpoch: 1,
      frame: { id: 9, method: "vendor/unknown" },
    };
    const fixture = loadFixture(
      variant("fake-lifecycle-1.0.0.ndjson", (lines) => [...lines.slice(0, -1), JSON.stringify(unmet)]),
    );
    expect(checkReplay(fixture, await replay(fixture, "in-process"))).toContain("agent side: not_exhausted");
  });

  test("a changed expectation (request key) is a concrete difference", async () => {
    const fixture = loadFixture(
      variant(
        "fake-lifecycle-1.0.0.ndjson",
        (lines) => lines,
        (lines) => lines.map((line) => line.replace("/1/n0", "/1/s0")),
      ),
    );
    expect(checkReplay(fixture, await replay(fixture, "in-process"))).toContain(
      "event 6: expected request.opened, got request.opened",
    );
  });
});

const capture = (records = source().records): RecordInput => ({
  manifest: {
    formatVersion: 1,
    agent: "fake",
    cliVersion: "1.0.0",
    protocolFingerprint: "fake-dialect-v1",
    scenario: "recorded",
  },
  records,
  expected: source().expected,
  volatile: ["params.sessionId"],
  volatileEvents: ["sessionId"],
});
const recordedLines = (dir: string, file: string) =>
  readFileSync(path.join(dir, file), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => toRecord(JSON.parse(line)));

const startedWith = (ordinal: number, sessionId: string) => ({
  ordinal,
  direction: "agent-to-client" as const,
  connEpoch: 1,
  frame: { method: "session/started", params: { sessionId } },
});

describe("INV-FAKEAGENT-002 recording is explicit and refuses secrets", () => {
  test.each([
    ["CI", { CI: "true" }, syntheticScanner(), "record_refused"],
    ["GitHub Actions", { GITHUB_ACTIONS: "true" }, syntheticScanner(), "record_refused"],
    ["no scanner", {}, undefined, "record_refused"],
  ] as const)("%s: refused before anything is written", (_name, env, scanner, code) => {
    const dir = tempDir();
    expect(failure(() => recordFixture(capture(), { scanner, sink: confinedSink(dir), env }))).toStartWith(`${code}|`);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a capture holding a canary or an exact secret value is refused with rule names only", () => {
    const dir = tempDir();
    const leaked = [...source().records];
    const second = leaked[1];
    if (second === undefined) throw new Error("fixture too short");
    leaked[1] = {
      ...second,
      frame: { method: "message/completed", params: { text: "token tt-canary-Zx81 and hunter2-value" } },
    };
    const result = failure(() =>
      recordFixture(capture(leaked), {
        scanner: syntheticScanner(["hunter2-value"]),
        sink: confinedSink(dir),
        env: {},
      }),
    );
    expect(result).toStartWith("unsafe_capture|");
    expect(result).toContain("canary");
    expect(result).toContain("exact-value");
    expect(result).not.toContain("tt-canary-Zx81");
    expect(result).not.toContain("hunter2-value");
    expect(readdirSync(dir)).toEqual([]);
  });

  test.each([["params.requestId"], ["result.decision"], ["method"], ["params.kind"]])(
    "%s can never be volatile",
    (entry) => {
      const input = { ...capture(), volatile: [entry] };
      const sink = confinedSink(tempDir());
      expect(failure(() => recordFixture(input, { scanner: syntheticScanner(), sink, env: {} }))).toStartWith(
        "record_refused|",
      );
    },
  );

  test("volatile values are replaced only at declared paths, never in unrelated literals", () => {
    const dir = tempDir();
    const literal = { type: "message.completed", messageId: "m9", turnId: "t1", text: "s1" };
    const input = { ...capture(), expected: [...source().expected, literal] };
    const name = recordFixture(input, { scanner: syntheticScanner(), sink: confinedSink(dir), env: {} });
    const events = recordedLines(dir, name.replace(".ndjson", ".expected.ndjson"));
    expect(events[0]).toMatchObject({ type: "session.started", sessionId: "volatile-1" });
    expect(events.at(-1)).toEqual(literal);
  });

  test("two volatile values never collapse into one placeholder", () => {
    const dir = tempDir();
    const input = {
      ...capture([startedWith(1, "x"), startedWith(2, "volatile-1")]),
      expected: [
        { type: "session.started", sessionId: "x" },
        { type: "session.started", sessionId: "volatile-1" },
      ],
    };
    const name = recordFixture(input, { scanner: syntheticScanner(), sink: confinedSink(dir), env: {} });
    const ids = recordedLines(dir, name.replace(".ndjson", ".expected.ndjson")).map((event) => event["sessionId"]);
    expect(ids).toEqual(["volatile-1", "volatile-2"]);
    const frames = recordedLines(dir, name)
      .slice(1)
      .map((record) => JSON.stringify(record["frame"]));
    expect(frames).toEqual([
      JSON.stringify({ method: "session/started", params: { sessionId: "volatile-1" } }),
      JSON.stringify({ method: "session/started", params: { sessionId: "volatile-2" } }),
    ]);
  });

  test("a clean capture becomes a recorded fixture that replays in both modes", async () => {
    const dir = tempDir();
    const name = recordFixture(capture(), { scanner: syntheticScanner(), sink: confinedSink(dir), env: {} });
    expect(readdirSync(dir).toSorted()).toEqual([name.replace(".ndjson", ".expected.ndjson"), name]);
    const recorded = loadFixture(path.join(dir, name));
    expect(recorded.manifest).toMatchObject({
      provenance: "recorded",
      redaction: { rule: "synthetic-test", credentialSafe: false },
    });
    expect(JSON.stringify(recorded)).toContain("volatile-1");
    expect(JSON.stringify(recorded)).not.toContain('"s1"');
    for (const mode of ["in-process", "stdio"] as const)
      expect(checkReplay(recorded, await replay(recorded, mode))).toEqual([]);
  });

  test("the sink writes only new, well-named files inside its directory", () => {
    const dir = tempDir();
    const sink = confinedSink(dir);
    expect(failure(() => sink.write("../fake-x-1.0.0.ndjson", ""))).toStartWith("record_refused|");
    expect(failure(() => sink.write("notes.txt", ""))).toStartWith("record_refused|");
    sink.write("fake-x-1.0.0.ndjson", "{}\n");
    expect(failure(() => sink.write("fake-x-1.0.0.ndjson", "{}\n"))).toContain("EEXIST");
  });
});
