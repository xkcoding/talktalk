import { expect, test } from "bun:test";

import {
  effectContext,
  HeldWritePort,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { loadFixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import type { WritePort } from "../contract.ts";
import type { Envelope } from "./envelope.ts";
import type { InitializeParams } from "./generated/InitializeParams.ts";
import { CodexTransport } from "./transport.ts";

const params: InitializeParams = {
  clientInfo: { name: "talktalk", title: "talktalk", version: "0.0.0" },
  capabilities: { experimentalApi: true, requestAttestation: false },
};
const bytes = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
function harness(write: WritePort = new RecordingWritePort(), maxFrameBytes = 1024) {
  const identity = testIdentity();
  const ctx = effectContext(identity);
  const scheduler = new VirtualScheduler();
  const events: Envelope[] = [];
  const errors: string[] = [];
  const transport = new CodexTransport({
    identity,
    write,
    scheduler,
    maxFrameBytes,
    requestTimeoutMs: 1000,
    onRequest: (event) => events.push(event),
    onNotification: (event) => events.push(event),
    onError: (code) => errors.push(code),
  });
  return { transport, ctx, identity, scheduler, events, errors, write };
}
async function ready(h: ReturnType<typeof harness>) {
  const initialized = h.transport.initialize(params, h.ctx);
  h.transport.receive(bytes({ id: 0, result: { userAgent: "codex-cli/0.177.3" } }));
  expect((await initialized).ok).toBe(true);
}

test.each(["initialize-success", "initialize-error", "initialize-bidirectional"])(
  "INV-ADAPTER-005: replay %s retains typed IDs and handshake ordering",
  async (scenario) => {
    const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-${scenario}-0.177.3.ndjson`);
    expect(fixture.manifest.provenance).toBe("synthetic");
    expect(fixture.manifest.cliVersion).toBe("0.177.3");
    const write = new RecordingWritePort();
    const h = harness(write);
    const initialized = h.transport.initialize(params, h.ctx);
    expect(await h.transport.request("thread/start", {}, h.ctx)).toMatchObject({ ok: false });
    for (const record of fixture.records) {
      if (record.direction === "agent-to-client") h.transport.receive(bytes(record.frame));
    }
    const result = await initialized;
    if (scenario === "initialize-bidirectional") {
      expect((await h.transport.respond(0, { decision: "decline" }, h.ctx)).ok).toBe(true);
      expect((await h.transport.respond("0", { decision: "decline" }, h.ctx)).ok).toBe(true);
    }
    expect(write.frames()).toEqual(
      fixture.records.filter((row) => row.direction === "client-to-agent").map((row) => row.frame),
    );
    const observed: unknown[] = [{ ready: h.transport.ready, ok: result.ok }, ...h.events];
    expect(observed).toEqual([...fixture.expected]);
    expect(h.scheduler.pending()).toBe(0);
    expect(JSON.stringify(h.errors)).not.toContain("synthetic-secret");
  },
);

test("string and numeric client IDs resolve independently; request direction cannot resolve a client call", async () => {
  const write = new RecordingWritePort();
  const h = harness(write);
  await ready(h);
  const first = h.transport.request("account/read", {}, h.ctx, 7);
  const second = h.transport.request("account/read", {}, h.ctx, "7");
  h.transport.receive(bytes({ id: 7, method: "item/commandExecution/requestApproval", params: {} }));
  h.transport.receive(bytes({ id: "7", result: "string" }));
  h.transport.receive(bytes({ id: 7, result: "number" }));
  expect(await first).toEqual({ ok: true, value: "number" });
  expect(await second).toEqual({ ok: true, value: "string" });
  expect((await h.transport.respond(7, { decision: "decline" }, h.ctx)).ok).toBe(true);
  expect(h.events).toHaveLength(1);
  expect(await h.transport.request("account/read", {}, h.ctx, 7)).toMatchObject({ ok: false });
  expect((await h.transport.respond(7, {}, h.ctx)).ok).toBe(false);
});

test("UTF-8 split inside a character and batched newline frames preserve message bytes", async () => {
  const h = harness();
  await ready(h);
  const notification = { method: "item/agentMessage/delta", params: { delta: "中文" } };
  const data = new Uint8Array([...bytes(notification), ...bytes(notification)]);
  for (const byte of data) h.transport.receive(new Uint8Array([byte]));
  const expected: Envelope = { kind: "notification", ...notification };
  expect(h.events).toEqual([expected, expected]);
  h.transport.receive(data);
  expect(h.events).toHaveLength(4);
});

test.each([
  { line: "synthetic-secret\n" },
  { line: "[]\n" },
  { line: '{"id":null,"result":1}\n' },
  { line: '{"id":9007199254740992,"result":1}\n' },
  { line: '{"id":1,"result":1,"error":{}}\n' },
  { line: '{"id":1,"method":"x","result":1}\n' },
  { line: '{"id":1}\n' },
  { line: '{"id":1,"error":{"code":"bad"}}\n' },
])("malformed envelope closes without echoing raw data", async ({ line }) => {
  const h = harness();
  const init = h.transport.initialize(params, h.ctx);
  h.transport.receive(new TextEncoder().encode(line));
  expect((await init).ok).toBe(false);
  expect(h.transport.ready).toBe(false);
  expect(h.errors).toContain("invalid_envelope");
  expect(JSON.stringify(h.errors)).not.toContain("synthetic-secret");
});

test.each([{ data: new Uint8Array([0xff, 0x0a]) }, { data: new Uint8Array(1025).fill(65) }])(
  "invalid UTF-8 and oversized unterminated frames stop the stream",
  ({ data }) => {
    const h = harness();
    h.transport.receive(data);
    h.transport.receive(bytes({ method: "ignored" }));
    expect(h.errors).toEqual(["invalid_frame"]);
    expect(h.events).toEqual([]);
  },
);

test.each([
  "config/read",
  "config/value/write",
  "config/batchWrite",
  "externalAgentConfig/import",
  "thread/shellCommand",
  "turn/steer",
  "thread/fork",
  "thread/rollback",
])("INV-ADAPTER-001: forbidden method %s produces zero bytes", async (method) => {
  const write = new RecordingWritePort();
  const h = harness(write);
  await ready(h);
  const count = write.writes.length;
  expect((await h.transport.request(method, {}, h.ctx)).ok).toBe(false);
  expect(write.writes.length).toBe(count);
});

test("EOF preserves loss and rejects every pending request; incomplete final frame is an error", async () => {
  const h = harness();
  await ready(h);
  const pending = h.transport.request("turn/start", {}, h.ctx);
  h.transport.receive(new TextEncoder().encode('{"id":'));
  h.transport.eof();
  expect(await pending).toMatchObject({ ok: false, refusal: { code: "transport_lost" } });
  expect(h.errors).toEqual(["unterminated_frame"]);
});

test("INV-CRED-001: remote errors, thrown writes and stderr never expose raw secrets", async () => {
  const write = new RecordingWritePort();
  const h = harness(write);
  await ready(h);
  const pending = h.transport.request("account/read", {}, h.ctx);
  h.transport.receive(bytes({ id: 1, error: { code: -1, message: "synthetic-secret", data: "synthetic-secret" } }));
  expect(await pending).toMatchObject({ ok: false, refusal: { reason: "remote_rpc_error" } });
  h.transport.stderr(new TextEncoder().encode("synthetic-secret"));
  write.queue("throw");
  expect((await h.transport.request("account/read", {}, h.ctx)).ok).toBe(false);
  expect(h.errors).toEqual(["stderr_omitted", "write_outcome_unknown"]);
});

test("handshake waits for write acceptance; blocked writes have an injected deadline", async () => {
  const write = new HeldWritePort();
  const h = harness(write);
  const init = h.transport.initialize(params, h.ctx);
  h.transport.receive(bytes({ id: 0, result: {} }));
  expect(h.transport.ready).toBe(false);
  h.scheduler.advance(1000);
  expect((await init).ok).toBe(false);
  expect(h.transport.ready).toBe(false);
  write.release({ written: true });
  expect(h.scheduler.pending()).toBe(0);
});

test("stale effect context and resolved server request cannot send bytes", async () => {
  const write = new RecordingWritePort();
  const h = harness(write);
  await ready(h);
  h.transport.receive(bytes({ id: 1, method: "item/commandExecution/requestApproval", params: {} }));
  h.transport.resolveServer(1);
  expect((await h.transport.respond(1, {}, h.ctx)).ok).toBe(false);
  expect((await h.transport.request("account/read", {}, { ...h.ctx, connEpoch: 99 })).ok).toBe(false);
  expect(write.frames()).toHaveLength(2);
});

test.each(["refused", "eof", "accepted"] as const)("initialized write %s controls readiness", async (outcome) => {
  const submitted = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<import("../contract.ts").WriteReceipt>();
  let count = 0;
  const h = harness({
    write: () => {
      count += 1;
      if (count === 1) return Promise.resolve({ written: true });
      submitted.resolve();
      return receipt.promise;
    },
  });
  const initialized = h.transport.initialize(params, h.ctx);
  h.transport.receive(bytes({ id: 0, result: {} }));
  await submitted.promise;
  expect(h.transport.ready).toBe(false);
  expect((await h.transport.request("thread/start", {}, h.ctx)).ok).toBe(false);
  if (outcome === "eof") h.transport.eof();
  else receipt.resolve(outcome === "accepted" ? { written: true } : { written: false, reason: "superseded" });
  expect((await initialized).ok).toBe(outcome === "accepted");
  expect(h.transport.ready).toBe(outcome === "accepted");
  expect(h.scheduler.pending()).toBe(0);
});

test("production initialize always declares experimentalApi for background cleanup", async () => {
  const write = new RecordingWritePort();
  const h = harness(write);
  const initialized = h.transport.initialize({ clientInfo: params.clientInfo }, h.ctx);
  h.transport.receive(bytes({ id: 0, result: {} }));
  expect((await initialized).ok).toBe(true);
  expect(write.frames()[0]).toMatchObject({ params: { capabilities: { experimentalApi: true } } });
});

test.each(["stale_claim", "superseded", "lane_closed"] as const)(
  "host no-byte refusal %s permits a fresh owner decline through the real transport",
  async (reason) => {
    let refused = false;
    const written: unknown[] = [];
    const h = harness({
      write: async (line) => {
        if (refused) return { written: false, reason };
        written.push(JSON.parse(line));
        return { written: true };
      },
    });
    await ready(h);
    h.transport.receive(bytes({ id: 42, method: "item/commandExecution/requestApproval", params: {} }));
    refused = true;
    expect((await h.transport.respond(42, { decision: "accept" }, h.ctx)).ok).toBe(false);
    refused = false;
    expect((await h.transport.respond(42, { decision: "decline" }, effectContext(h.identity))).ok).toBe(true);
    expect(written.at(-1)).toEqual({ id: 42, result: { decision: "decline" } });
    expect(written.some((frame) => JSON.stringify(frame).includes('"accept"'))).toBe(false);
  },
);
