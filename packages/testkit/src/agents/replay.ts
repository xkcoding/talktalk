// Versioned NDJSON replay (README.md "Fixtures"). Replay only: a missing or invalid fixture fails;
// nothing here records, falls back to a real agent, or touches the network.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { encodeRequestKey, encodeUlid } from "../../../../packages/protocol/src/index.ts";
import type { AgentEvent, OpResult, SessionIdentity, WriteAccepted } from "./contract.ts";
import { startRun, type Run } from "./scenarios.ts";
import { isObj, validateScript, type Frame, type Script, type ScriptFailure, type Step } from "./script.ts";
import type { FakeMode } from "./session.ts";

export const FORMAT_VERSION = 1;
export const DIRECTIONS = ["client-to-agent", "agent-to-client", "control"] as const;

export interface Manifest {
  readonly formatVersion: number;
  readonly agent: string;
  readonly cliVersion: string;
  readonly protocolFingerprint: string;
  readonly scenario: string;
  readonly provenance: "synthetic" | "recorded";
  readonly redaction: { readonly rule: string; readonly revision: number; readonly credentialSafe: boolean };
}

export type Control =
  | { readonly kind: "delay"; readonly ms: number }
  | { readonly kind: "malformed"; readonly text: string }
  | { readonly kind: "redeliver"; readonly of: number }
  | { readonly kind: "exit"; readonly code: number | null; readonly signal?: string };

export interface FixtureRecord {
  readonly ordinal: number;
  readonly direction: (typeof DIRECTIONS)[number];
  readonly connEpoch: number;
  /** Relative logical time in ms; informational, never waited for. */
  readonly at?: number;
  readonly frame?: Frame;
  readonly control?: Control;
}

/** A normalized event without `origin` and `observedAt` (checked separately). */
export type ExpectedEvent = Readonly<Record<string, unknown>>;

export interface Fixture {
  readonly name: string;
  readonly manifest: Manifest;
  readonly records: readonly FixtureRecord[];
  readonly expected: readonly ExpectedEvent[];
}

export type FixtureErrorCode = "fixture_missing" | "fixture_invalid" | "record_refused" | "unsafe_capture";

/** Messages name files, line numbers and fields only, never recorded content. */
export class FixtureError extends Error {
  readonly code: FixtureErrorCode;
  constructor(code: FixtureErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export const FIXTURE_NAME = /^([a-z0-9]+)-([a-z0-9-]+)-(\d+\.\d+\.\d+)\.ndjson$/;
export const expectationName = (name: string): string => name.replace(/\.ndjson$/, ".expected.ndjson");

function parseLines(file: string, text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line, index): unknown => {
      try {
        return JSON.parse(line);
      } catch {
        throw new FixtureError("fixture_invalid", `${file} line ${index + 1}: not JSON`);
      }
    });
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

function parseManifest(value: unknown, name: string): Manifest | string[] {
  if (!isObj(value)) return ["manifest is not an object"];
  const problems: string[] = [];
  if (value["formatVersion"] !== FORMAT_VERSION)
    problems.push(`unsupported formatVersion (expected ${FORMAT_VERSION})`);
  const [agent, cliVersion, protocolFingerprint, scenario] = [
    "agent",
    "cliVersion",
    "protocolFingerprint",
    "scenario",
  ].map((field) => text(value[field]) ?? (problems.push(`manifest.${field} missing`), ""));
  const provenance = value["provenance"];
  if (provenance !== "synthetic" && provenance !== "recorded") problems.push("manifest.provenance invalid");
  const redaction = value["redaction"];
  const rule = isObj(redaction) ? text(redaction["rule"]) : undefined;
  const revision = isObj(redaction) ? redaction["revision"] : undefined;
  const credentialSafe = isObj(redaction) ? redaction["credentialSafe"] : undefined;
  if (rule === undefined || typeof revision !== "number" || typeof credentialSafe !== "boolean")
    problems.push("manifest.redaction invalid");
  const match = FIXTURE_NAME.exec(name);
  if (match === null || match[1] !== agent || match[2] !== scenario || match[3] !== cliVersion)
    problems.push("file name does not match <agent>-<scenario>-<cliVersion>.ndjson of the manifest");
  if (problems.length > 0 || (provenance !== "synthetic" && provenance !== "recorded")) return problems;
  return {
    formatVersion: FORMAT_VERSION,
    agent: agent ?? "",
    cliVersion: cliVersion ?? "",
    protocolFingerprint: protocolFingerprint ?? "",
    scenario: scenario ?? "",
    provenance,
    redaction: { rule: rule ?? "", revision: Number(revision), credentialSafe: credentialSafe === true },
  };
}

function parseControl(value: unknown): Control | undefined {
  if (!isObj(value)) return undefined;
  const { kind, ms, text: line, of, code, signal } = value;
  if (kind === "delay" && typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0) return { kind, ms };
  if (kind === "malformed" && typeof line === "string") return { kind, text: line };
  if (kind === "redeliver" && typeof of === "number") return { kind, of };
  if (kind === "exit" && (code === null || typeof code === "number"))
    return typeof signal === "string" ? { kind, code, signal } : { kind, code };
  return undefined;
}

function parseRecords(values: readonly unknown[]): FixtureRecord[] | string[] {
  const problems: string[] = [];
  const records: FixtureRecord[] = [];
  let [last, at, epoch] = [0, 0, 0];
  values.forEach((value, index) => {
    const line = index + 2;
    if (!isObj(value)) {
      problems.push(`line ${line}: record is not an object`);
      return;
    }
    const { ordinal, direction, connEpoch, frame } = value;
    const time = value["at"];
    if (typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal <= last)
      problems.push(`line ${line}: ordinal not strictly increasing`);
    else last = ordinal;
    const known = DIRECTIONS.find((entry) => entry === direction);
    if (known === undefined) problems.push(`line ${line}: unknown direction`);
    if (typeof connEpoch !== "number" || !Number.isSafeInteger(connEpoch) || connEpoch < 1)
      problems.push(`line ${line}: connEpoch invalid`);
    else if (epoch !== 0 && connEpoch !== epoch) problems.push(`line ${line}: one connection epoch per fixture`);
    else epoch = connEpoch;
    if (time !== undefined && (typeof time !== "number" || time < at))
      problems.push(`line ${line}: at must be a non-decreasing number`);
    else if (typeof time === "number") at = time;
    const control = known === "control" ? parseControl(value["control"]) : undefined;
    if (known === "control" ? control === undefined : !isObj(frame))
      problems.push(`line ${line}: ${known === "control" ? "control" : "frame"} missing or invalid`);
    if (problems.length > 0 || known === undefined || typeof ordinal !== "number") return;
    const base = { ordinal, direction: known, connEpoch: epoch, ...(typeof time === "number" ? { at: time } : {}) };
    records.push(control === undefined ? { ...base, ...(isObj(frame) ? { frame } : {}) } : { ...base, control });
  });
  return problems.length > 0 ? problems : records;
}

/** Loads and validates `<dir>/<name>` and its paired expectation file. */
export function loadFixture(file: string): Fixture {
  const name = path.basename(file);
  const expectedFile = path.join(path.dirname(file), expectationName(name));
  for (const required of [file, expectedFile])
    if (!existsSync(required)) throw new FixtureError("fixture_missing", `${path.basename(required)} does not exist`);
  const [head, ...rest] = parseLines(name, readFileSync(file, "utf8"));
  const manifest = parseManifest(head, name);
  const records = parseRecords(rest);
  const problems = [
    ...(Array.isArray(manifest) ? manifest : []),
    ...records.filter((entry) => typeof entry === "string"),
  ];
  if (Array.isArray(manifest) || problems.length > 0)
    throw new FixtureError("fixture_invalid", `${name}: ${problems.join("; ")}`);
  const expected = parseLines(expectationName(name), readFileSync(expectedFile, "utf8"));
  const events = expected.filter(isObj);
  if (events.length !== expected.length)
    throw new FixtureError("fixture_invalid", `${expectationName(name)}: every line must be an event`);
  const fixture: Fixture = {
    name,
    manifest,
    records: records.filter((entry) => typeof entry !== "string"),
    expected: events,
  };
  const scriptProblems = validateScript(toScript(fixture));
  if (scriptProblems.length > 0) throw new FixtureError("fixture_invalid", `${name}: ${scriptProblems.join("; ")}`);
  return fixture;
}

function toStep(record: FixtureRecord): Step {
  const { ordinal, frame = {}, control } = record;
  if (record.direction === "agent-to-client") return { ordinal, op: "emit", frame };
  if (record.direction === "client-to-agent") return { ordinal, op: "expect", frame };
  switch (control?.kind) {
    case "delay":
      return { ordinal, op: "delay", ms: control.ms };
    case "malformed":
      return { ordinal, op: "raw", text: control.text };
    case "redeliver":
      return { ordinal, op: "redeliver", of: control.of };
    case "exit":
      return control.signal === undefined
        ? { ordinal, op: "exit", code: control.code }
        : { ordinal, op: "exit", code: control.code, signal: control.signal };
    default:
      throw new FixtureError("fixture_invalid", `ordinal ${ordinal}: unknown control`);
  }
}

export const toScript = (fixture: Fixture): Script => ({ scriptId: fixture.name, steps: fixture.records.map(toStep) });

const fixedUlid = (n: number): string => encodeUlid(n, new Uint8Array(10));

/** Fixed ids so recorded request keys and sources compare exactly across runs. */
export function replayIdentity(connEpoch: number): SessionIdentity {
  return {
    taskId: `task_${fixedUlid(1)}`,
    attemptId: `attempt_${fixedUlid(2)}`,
    generation: 1,
    laneId: `lane_${fixedUlid(3)}`,
    instanceId: `agent_${fixedUlid(4)}`,
    connEpoch,
  };
}

function answersOf(value: unknown): Record<string, readonly string[]> {
  const answers: Record<string, readonly string[]> = {};
  if (isObj(value))
    for (const [id, picked] of Object.entries(value))
      if (Array.isArray(picked)) answers[id] = picked.filter((entry): entry is string => typeof entry === "string");
  return answers;
}

/** Plays the client side of the fake dialect: each expected client line becomes a session call. */
function clientCall(run: Run, frame: Frame): Promise<OpResult<WriteAccepted>> {
  const params = isObj(frame["params"]) ? frame["params"] : {};
  const result = isObj(frame["result"]) ? frame["result"] : {};
  const { session, identity } = run;
  if (frame["method"] === "turn/start") {
    const input = isObj(params["input"]) ? params["input"] : {};
    return session.send({ text: text(input["text"]) ?? "" }, run.ctx());
  }
  if (frame["method"] === "turn/interrupt") return session.interrupt(run.ctx());
  if (frame["method"] === "session/resume") {
    const threadId = text(params["threadId"]) ?? "";
    return session.resume({ threadId, by: "owner", previousConnEpoch: identity.connEpoch - 1 }, run.ctx());
  }
  const id = frame["id"];
  const requestKey = encodeRequestKey(identity.laneId, identity.connEpoch, typeof id === "number" ? id : String(id));
  const decision = result["decision"];
  if (decision === "accept" || decision === "decline")
    return session.respond({ requestKey, kind: "decision", decision }, run.answerCtx(requestKey));
  return session.respond(
    { requestKey, kind: "answers", answers: answersOf(result["answers"]) },
    run.answerCtx(requestKey),
  );
}

export interface ReplayResult {
  readonly events: readonly AgentEvent[];
  readonly writes: readonly unknown[];
  readonly failures: readonly ScriptFailure[];
  readonly results: readonly OpResult<WriteAccepted>[];
}

export async function replay(
  fixture: Fixture,
  mode: FakeMode,
  options: { chunkSize?: number } = {},
): Promise<ReplayResult> {
  const connEpoch = fixture.records[0]?.connEpoch ?? 1;
  const run = await startRun(mode, toScript(fixture), { identity: replayIdentity(connEpoch), ...options });
  let lines = 0;
  const { transport } = run.session;
  for (const record of fixture.records) {
    if (record.direction === "agent-to-client" || record.control?.kind === "malformed") lines += 1;
    if (record.direction === "client-to-agent" && record.frame !== undefined) {
      await transport.whenReceived(lines);
      if (run.session.snapshot().state === "closed") break;
      await run.record(clientCall(run, record.frame));
    } else if (record.control?.kind === "delay") {
      // The agent may have exited (e.g. after a mismatch) before reaching the delay.
      await Promise.race([run.scheduler.whenPending(), transport.exited]);
      run.scheduler.advance(record.control.ms);
    }
  }
  if (fixture.records.at(-1)?.control?.kind !== "exit") await run.session.close();
  await run.session.transport.exited;
  return { events: run.log.events, writes: run.writes.frames(), failures: run.session.failures, results: run.results };
}

export const projectEvent = (event: AgentEvent): ExpectedEvent => {
  const { origin: _origin, observedAt: _observedAt, ...rest } = event;
  return rest;
};

/** Every difference between a replay and its fixture; empty means the replay passed. */
export function checkReplay(fixture: Fixture, result: ReplayResult): string[] {
  const problems: string[] = result.failures.map((failure) => `agent side: ${failure.kind}`);
  const outbound = fixture.records
    .filter((record) => record.direction === "client-to-agent")
    .map((record) => record.frame);
  if (!Bun.deepEquals(result.writes, outbound, true))
    problems.push("outbound lines differ from client-to-agent records");
  const events = result.events.map(projectEvent);
  const length = Math.max(events.length, fixture.expected.length);
  for (let index = 0; index < length; index += 1)
    if (!Bun.deepEquals(events[index], fixture.expected[index], true))
      problems.push(
        `event ${index}: expected ${String(fixture.expected[index]?.["type"])}, got ${String(events[index]?.["type"])}`,
      );
  const identity = replayIdentity(fixture.records[0]?.connEpoch ?? 1);
  if (result.events.some((event) => !Bun.deepEquals(event.origin, identity, true)))
    problems.push("event origin differs from the session");
  return problems;
}

/** Serializes a fixture back to NDJSON (manifest line first). */
export const fixtureText = (manifest: Manifest, records: readonly FixtureRecord[]): string =>
  [manifest, ...records].map((line) => `${JSON.stringify(line)}\n`).join("");
