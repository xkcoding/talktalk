// Record mode: a separate, explicit entrypoint that turns an already-captured session into a
// fixture. CI refuses it; it needs an injected secret scanner, refuses unsafe captures, and writes
// only through a confined sink. Replay never calls it (no fallback). The capture itself (a real,
// opt-in agent run) belongs to the consuming adapter change.
import { openSync, closeSync, writeSync } from "node:fs";
import path from "node:path";

import {
  expectationName,
  FIXTURE_NAME,
  fixtureText,
  FixtureError,
  type ExpectedEvent,
  type FixtureRecord,
  type Manifest,
} from "./replay.ts";
import { isObj, type Frame } from "./script.ts";

export interface SecretFinding {
  readonly rule: string;
}

/** Pattern and exact-value scanner (the production one comes from credentials-keychain). */
export interface SecretScanner {
  readonly id: string;
  readonly revision: number;
  /** Only a production scanner may claim this; the synthetic one never does. */
  readonly credentialSafe: boolean;
  scan(text: string): readonly SecretFinding[];
}

/** Test scanner: canary patterns plus exact values. Recorded fixtures say it is not credential-safe. */
export function syntheticScanner(exactValues: readonly string[] = []): SecretScanner {
  const patterns: readonly [string, RegExp][] = [
    ["canary", /tt-canary-[A-Za-z0-9]+/],
    ["api-key-like", /\bsk-[A-Za-z0-9_-]{16,}/],
    ["bearer", /Bearer\s+[A-Za-z0-9._-]{8,}/],
  ];
  return {
    id: "synthetic-test",
    revision: 1,
    credentialSafe: false,
    scan: (text) => [
      ...patterns.filter(([, pattern]) => pattern.test(text)).map(([rule]) => ({ rule })),
      ...exactValues.filter((value) => value.length > 0 && text.includes(value)).map(() => ({ rule: "exact-value" })),
    ],
  };
}

export interface FixtureSink {
  /** Writes one new file; refuses names outside the fixture pattern and existing files. */
  write(name: string, text: string): void;
}

export function confinedSink(dir: string): FixtureSink {
  const root = path.resolve(dir);
  return {
    write(name, text) {
      const base = name.replace(/\.expected\.ndjson$/, ".ndjson");
      if (!FIXTURE_NAME.test(base) || path.basename(name) !== name)
        throw new FixtureError(
          "record_refused",
          "fixture name outside <agent>-<scenario>-<cliVersion>[.expected].ndjson",
        );
      const target = path.join(root, name);
      if (path.dirname(target) !== root)
        throw new FixtureError("record_refused", "fixture path escapes the sink directory");
      const fd = openSync(target, "wx");
      try {
        writeSync(fd, text);
      } finally {
        closeSync(fd);
      }
    },
  };
}

/** Paths the volatile normalizer must never touch: request ids, decisions, action scope. */
const NEVER_VOLATILE = [
  "id",
  "params.requestId",
  "result",
  "params.action",
  "params.availableDecisions",
  "params.summary",
];

export interface RecordInput {
  readonly manifest: Omit<Manifest, "provenance" | "redaction">;
  readonly records: readonly FixtureRecord[];
  readonly expected: readonly ExpectedEvent[];
  /** Dot paths inside frames (e.g. `params.sessionId`) replaced by stable placeholders. */
  readonly volatile?: readonly string[];
}

export interface RecordDeps {
  readonly scanner: SecretScanner | undefined;
  readonly sink: FixtureSink;
  readonly env: Readonly<Record<string, string | undefined>>;
}

function normalizeVolatile(input: RecordInput): { records: FixtureRecord[]; expected: ExpectedEvent[] } {
  const paths = input.volatile ?? [];
  const forbidden = paths.filter((entry) =>
    NEVER_VOLATILE.some((never) => entry === never || entry.startsWith(`${never}.`)),
  );
  if (forbidden.length > 0)
    throw new FixtureError("record_refused", `paths may not be volatile: ${forbidden.join(", ")}`);
  const mapping = new Map<string, string>();
  const placeholder = (value: string): string => {
    const known = mapping.get(value) ?? `volatile-${mapping.size + 1}`;
    mapping.set(value, known);
    return known;
  };
  const records = input.records.map((record) => {
    if (record.frame === undefined) return record;
    let frame: Frame = record.frame;
    for (const dotted of paths) frame = replaceAt(frame, dotted.split("."), placeholder);
    return { ...record, frame };
  });
  // The same bijection on the expected events keeps identity relations between the two files.
  let expectedText = JSON.stringify(input.expected);
  for (const [value, replacement] of mapping)
    expectedText = expectedText.replaceAll(JSON.stringify(value), JSON.stringify(replacement));
  const parsed: unknown = JSON.parse(expectedText);
  return { records, expected: Array.isArray(parsed) ? parsed.filter(isObj) : [] };
}

/** A copy of `frame` with the string at `keys` replaced; other values are untouched. */
function replaceAt(frame: Frame, keys: readonly string[], replace: (value: string) => string): Frame {
  const [key, ...rest] = keys;
  if (key === undefined || !Object.hasOwn(frame, key)) return frame;
  const value = frame[key];
  if (rest.length === 0) return typeof value === "string" ? { ...frame, [key]: replace(value) } : frame;
  return isObj(value) ? { ...frame, [key]: replaceAt(value, rest, replace) } : frame;
}

/** Writes `<agent>-<scenario>-<cliVersion>.ndjson` and its expectation file; returns the name. */
export function recordFixture(input: RecordInput, deps: RecordDeps): string {
  if ((deps.env["CI"] ?? "") !== "" || (deps.env["GITHUB_ACTIONS"] ?? "") !== "")
    throw new FixtureError("record_refused", "record mode never runs in CI");
  const scanner = deps.scanner;
  if (scanner === undefined) throw new FixtureError("record_refused", "a secret scanner is required");
  const normalized = normalizeVolatile(input);
  const manifest: Manifest = {
    ...input.manifest,
    provenance: "recorded",
    redaction: { rule: scanner.id, revision: scanner.revision, credentialSafe: scanner.credentialSafe },
  };
  const name = `${manifest.agent}-${manifest.scenario}-${manifest.cliVersion}.ndjson`;
  if (!FIXTURE_NAME.test(name)) throw new FixtureError("record_refused", "manifest does not form a fixture name");
  const files: [string, string][] = [
    [name, fixtureText(manifest, normalized.records)],
    [expectationName(name), normalized.expected.map((event) => `${JSON.stringify(event)}\n`).join("")],
  ];
  const findings = files.flatMap(([file, text]) =>
    text
      .split("\n")
      .flatMap((line, index) => scanner.scan(line).map((finding) => `${file} line ${index + 1}: ${finding.rule}`)),
  );
  if (findings.length > 0) throw new FixtureError("unsafe_capture", findings.join("; "));
  for (const [file, text] of files) deps.sink.write(file, text);
  return name;
}
