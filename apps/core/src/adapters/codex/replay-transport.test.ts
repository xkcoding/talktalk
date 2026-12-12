import { expect } from "bun:test";

import {
  effectContext,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { loadFixture, type Fixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import { decodeEnvelope } from "./envelope.ts";
import { CodexProtocolGuard } from "./protocol-guard.ts";
import { assertFixture } from "./replay-assert.test.ts";
import { compareGenerated, verifyVersion } from "./schema.ts";
import { CodexTransport } from "./transport.ts";

const encode = (entries: [string, string][]) =>
  new Map(entries.map(([key, text]) => [key, new TextEncoder().encode(text)]));

export const transportVariants = [
  "initialize-success",
  "initialize-error",
  "initialize-prewrite",
  "initialize-both-zero",
  "initialize-typed",
  "failure-unknown-request",
  "failure-unknown-notification",
  "failure-malformed",
  "failure-oversized",
  "failure-eof",
  "failure-exit",
  "failure-add",
  "failure-change",
  "failure-delete",
  "failure-version",
  "failure-missing-fixture",
] as const;

export async function replayTransport(fixture: Fixture): Promise<readonly unknown[]> {
  const variant = fixture.manifest.scenario.replace("matrix-", "");
  const first = decodeEnvelope(JSON.stringify(fixture.records[0]?.frame));
  if (["failure-add", "failure-change", "failure-delete"].includes(variant)) {
    if (first?.kind !== "response") throw new Error("drift_fixture_invalid");
    const maps: { before: [string, string][]; after: [string, string][] } = JSON.parse(JSON.stringify(first.result));
    assertFixture(compareGenerated(encode(maps.before), encode(maps.after)), fixture.expected);
    return [];
  }
  if (variant === "failure-version" || variant === "failure-missing-fixture") {
    if (first?.kind !== "response" || typeof first.result !== "string") throw new Error("failure_fixture_invalid");
    let failure = "";
    try {
      if (variant === "failure-version") verifyVersion("codex-cli 0.177.3", first.result);
      else loadFixture(`${import.meta.dir}/fixtures/${first.result}`);
    } catch (error) {
      failure = error instanceof Error ? (error.message.split(":")[0] ?? "") : "invalid_error";
    }
    assertFixture({ failure }, fixture.expected[0]);
    return [];
  }
  const identity = testIdentity(),
    scheduler = new VirtualScheduler(),
    write = new RecordingWritePort();
  const ctx = effectContext(identity),
    errors: string[] = [],
    requests: unknown[] = [],
    notifications: string[] = [];
  const source = { kind: "journal" as const, laneId: identity.laneId, connEpoch: identity.connEpoch, journalOffset: 1 };
  let guard: CodexProtocolGuard;
  const transport = new CodexTransport({
    identity,
    write,
    scheduler,
    maxFrameBytes: 1024,
    onRequest: (frame) => {
      if (guard.observe(frame, source)) requests.push(frame.id);
    },
    onNotification: (frame) => {
      if (guard.observe(frame, source)) notifications.push(frame.method);
    },
    onError: (code) => errors.push(code),
  });
  guard = new CodexProtocolGuard({
    scheduler,
    transport,
    context: () => ctx,
    onError: () => errors.push("session.error"),
    diagnostic: (code) => notifications.push(code),
  });
  const initializing = transport.initialize(
    { clientInfo: { name: "talktalk", version: "0.0.0" }, capabilities: { experimentalApi: true } },
    ctx,
  );
  let prewrite = false;
  if (variant === "initialize-prewrite") prewrite = !(await transport.request("thread/start", {}, ctx)).ok;
  if (!variant.startsWith("initialize-")) {
    transport.receive(new TextEncoder().encode('{"id":0,"result":{}}\n'));
    expect((await initializing).ok).toBe(true);
  }
  for (const record of fixture.records) {
    if (record.frame !== undefined) transport.receive(new TextEncoder().encode(`${JSON.stringify(record.frame)}\n`));
    else if (record.control?.kind === "malformed") transport.receive(new TextEncoder().encode(record.control.text));
    else if (record.control?.kind === "exit") transport.close("process_exited");
    else if (record.control?.kind === "delay") transport.eof();
  }
  const initialized = await initializing;
  if (variant === "initialize-both-zero" || variant === "initialize-typed") {
    for (const id of requests) {
      if (typeof id !== "string" && typeof id !== "number") throw new Error("fixture_id_invalid");
      expect((await transport.respond(id, { decision: "decline" }, ctx)).ok).toBe(true);
    }
  }
  assertFixture(
    {
      ready: transport.ready,
      initialized: initialized.ok,
      prewrite,
      requests,
      notifications,
      errors,
      frames: write.frames().slice(1),
    },
    fixture.expected[0],
  );
  return write.frames();
}
