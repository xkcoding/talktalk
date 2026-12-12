import { expect, test } from "bun:test";

import {
  effectContext,
  RecordingWritePort,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { loadFixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import type { AgentEvent, EffectContext, SourceRef } from "../contract.ts";
import { codexCapabilities } from "./driver.ts";
import { JournalRpc } from "./journal-rpc.ts";
import { CodexLifecycle } from "./lifecycle.ts";
import { CodexPolicy } from "./policy.ts";
import { readinessFixture } from "./readiness-fixture.test.ts";
import { CodexTransport } from "./transport.ts";

const capabilities = codexCapabilities();
const threadResponse = {
  thread: { id: "thread-1", cwd: "/lane", turns: [] },
  cwd: "/lane",
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "readOnly", networkAccess: false },
};

async function harness() {
  const identity = testIdentity();
  const clock = new VirtualScheduler();
  const write = new RecordingWritePort();
  const waiting = new Map<number, () => void>();
  const events: AgentEvent[] = [];
  const errors: string[] = [];
  const isolationCalls: string[] = [];
  const turnExpectations: string[] = [];
  const isolation = {
    ready: false,
    beforeThread: () => {
      isolationCalls.push("before");
      return Promise.resolve({ ok: true as const, value: true as const });
    },
    afterThread: (id: string) => {
      isolationCalls.push(id);
      isolation.ready = true;
      return Promise.resolve({ ok: true as const, value: true as const });
    },
    observe: () => Promise.resolve(false),
    expectTurn: (id: string) => {
      turnExpectations.push(id);
    },
  };
  const transport = new CodexTransport({
    identity,
    scheduler: clock,
    onRequest: () => {},
    onNotification: () => {},
    onError: (code) => errors.push(code),
    write: {
      write: (line, ctx) => {
        const result = write.write(line, ctx);
        waiting.get(write.attempts.length)?.();
        return result;
      },
    },
  });
  let lifecycle: CodexLifecycle | undefined;
  const rpc = new JournalRpc(transport, identity, (frame, source) => lifecycle?.observe(frame, source));
  let offset = 0;
  const source = (): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset: ++offset,
  });
  const receive = (frame: unknown, origin = source()) => rpc.receive(JSON.stringify(frame), origin);
  const init = transport.initialize(
    {
      clientInfo: { name: "talktalk", title: "talktalk", version: "0.0.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    },
    effectContext(identity),
  );
  receive({ id: 0, result: {} });
  expect((await init).ok).toBe(true);
  const profile = {
    validated: true,
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    agentRealPath: "/approved/codex",
  };
  const policy = CodexPolicy.from(identity, profile, { cwd: "/lane", approvalPolicy: "on-request" });
  if (!policy.ok) throw new Error("test_policy_invalid");
  const readiness = await readinessFixture(identity);
  lifecycle = new CodexLifecycle({
    identity,
    rpc,
    policy: policy.value,
    isolation,
    readiness,
    capabilities,
    clock: virtualClock(clock),
    redact: (text) => text.replaceAll("synthetic-secret", "[redacted]"),
    onEvent: (event) => events.push(event),
  });
  const waitWrites = (count: number) =>
    write.attempts.length >= count ? Promise.resolve() : new Promise<void>((resolve) => waiting.set(count, resolve));
  return {
    lifecycle,
    rpc,
    transport,
    identity,
    clock,
    write,
    events,
    errors,
    source,
    receive,
    waitWrites,
    profile,
    isolation,
    isolationCalls,
    turnExpectations,
    policy: policy.value,
  };
}
async function start(h: Awaited<ReturnType<typeof harness>>, response = threadResponse) {
  const starting = h.lifecycle.start(effectContext(h.identity));
  await h.waitWrites(3);
  h.receive({ id: "lifecycle:0", result: response });
  return starting;
}

test.each(["success", "failed", "interrupted"])(
  "INV-ADAPTER-005: lifecycle %s replay preserves terminal and item evidence",
  async (variant) => {
    const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-lifecycle-${variant}-0.173.0.ndjson`);
    const h = await harness();
    const starting = h.lifecycle.start(effectContext(h.identity));
    let clientWrites = 2;
    let sending: ReturnType<CodexLifecycle["send"]> | undefined;
    for (const record of fixture.records) {
      if (record.direction === "client-to-agent") {
        if (record.frame?.["method"] === "turn/start") {
          expect((await starting).ok).toBe(true);
          sending = h.lifecycle.send({ text: "hello" }, effectContext(h.identity));
        }
        await h.waitWrites(++clientWrites);
        expect(h.write.frames().at(-1)).toEqual(record.frame);
      } else if (record.direction === "agent-to-client") h.receive(record.frame);
    }
    expect((await sending)?.ok).toBe(true);
    const projected: unknown[] = h.events.map(({ origin, observedAt, source, vendor, ...body }) => {
      expect(origin).toEqual(h.identity);
      expect(observedAt).toBe(virtualClock(h.clock).now());
      expect(source).toMatchObject({ kind: "journal", laneId: h.identity.laneId, connEpoch: h.identity.connEpoch });
      expect(vendor).toBeDefined();
      return body.type === "session.started"
        ? { ...body, readiness: { ...body.readiness, instanceId: "fixture-instance" } }
        : body;
    });
    expect(projected).toEqual([...fixture.expected]);
    expect(h.events[0]?.source).toMatchObject({ journalOffset: 3 });
    expect(h.isolationCalls).toEqual(["before", "thread-1"]);
    expect(h.lifecycle.snapshot()).toMatchObject({
      state: "idle",
      openItems: [],
      inFlight: [],
    });
    expect(JSON.stringify(h.events)).not.toContain("synthetic-secret");
    expect(h.clock.pending()).toBe(0);
  },
);

test("local write receipt returns before remote acknowledgement and prevents concurrent send", async () => {
  const h = await harness();
  expect((await start(h)).ok).toBe(true);
  const ctx = effectContext(h.identity);
  expect(await h.lifecycle.send({ text: "first" }, ctx)).toEqual({
    ok: true,
    value: { delivery: "accepted_locally", outboxId: ctx.outboxId },
  });
  expect(h.lifecycle.snapshot().state).toBe("turn_requested");
  expect((await h.lifecycle.send({ text: "second" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.write.frames()).toHaveLength(4);
  h.receive({ id: "lifecycle:1", result: { turn: { id: "turn-1", status: "inProgress" } } });
});

test("a terminal turn with an open item blocks new work and does not invent item completion", async () => {
  const h = await harness();
  await start(h);
  await h.lifecycle.send({ text: "first" }, effectContext(h.identity));
  h.receive({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1", status: "inProgress" } } });
  h.receive({
    method: "item/started",
    params: { threadId: "thread-1", turnId: "turn-1", item: { id: "open", type: "commandExecution" } },
  });
  h.receive({
    method: "turn/completed",
    params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } },
  });
  expect((await h.lifecycle.send({ text: "second" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.lifecycle.snapshot().openItems).toEqual(["open"]);
  expect(h.events.some((event) => event.type === "item.completed")).toBe(false);
  h.transport.close();
});

test("journal redelivery cannot duplicate events", async () => {
  const h = await harness();
  await start(h);
  await h.lifecycle.send({ text: "first" }, effectContext(h.identity));
  const frame = {
    method: "turn/started",
    params: { threadId: "thread-1", turn: { id: "turn-1", status: "inProgress" } },
  };
  const source = h.source();
  const live = frame;
  h.receive(live, source);
  h.receive(live, source);
  expect(h.events.filter((event) => event.type === "turn.started")).toHaveLength(1);
  h.transport.close();
});

test("lost write remains unknown and can never be resent", async () => {
  const h = await harness();
  await start(h);
  h.write.queue("throw");
  const ctx = effectContext(h.identity);
  expect((await h.lifecycle.send({ text: "first" }, ctx)).ok).toBe(false);
  expect(h.lifecycle.snapshot()).toMatchObject({
    state: "closed",
    inFlight: [{ outboxId: ctx.outboxId, outcome: "unknown" }],
  });
  const writes = h.write.attempts.length;
  expect((await h.lifecycle.send({ text: "retry" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.write.attempts).toHaveLength(writes);
});

test.each(["cwd", "reviewer", "sandbox", "policy"])("thread response %s mismatch fails readiness", async (mismatch) => {
  const h = await harness();
  const response = {
    ...threadResponse,
    ...(mismatch === "cwd" ? { cwd: "/elsewhere" } : {}),
    ...(mismatch === "reviewer" ? { approvalsReviewer: "guardian_subagent" } : {}),
    ...(mismatch === "sandbox" ? { sandbox: { type: "dangerFullAccess", networkAccess: true } } : {}),
    ...(mismatch === "policy" ? { approvalPolicy: "never" } : {}),
  };
  expect((await start(h, response)).ok).toBe(false);
  expect(h.events).toEqual([]);
  expect(h.isolationCalls).toEqual(["before"]);
});

test("every thread/start, resume and turn reapply policy and refuse unsupported fields", async () => {
  const h = await harness();
  for (const params of [h.policy.thread(), h.policy.resume("thread-1"), h.policy.turn("thread-1", "hi")])
    expect(params).toMatchObject({ cwd: "/lane", approvalPolicy: "on-request", approvalsReviewer: "user" });
  expect(h.policy.resume("thread-1")).toMatchObject({ threadId: "thread-1", sandbox: "read-only" });
  expect(h.policy.turn("thread-1", "hi")).toMatchObject({
    sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
  });
  for (const unsupported of [
    { readableRoots: [] },
    { sandbox: "workspace-write" },
    { sandbox: "externalSandbox" },
    { sandboxPolicy: { type: "workspaceWrite", readOnlyAccess: [] } },
    { sandboxPolicy: { type: "externalSandbox", networkAccess: "enabled" } },
  ])
    expect(
      CodexPolicy.from(h.identity, h.profile, { cwd: "/lane", approvalPolicy: "on-request", ...unsupported }).ok,
    ).toBe(false);
  expect(
    CodexPolicy.from(h.identity, { ...h.profile, validated: false }, { cwd: "/lane", approvalPolicy: "on-request" }).ok,
  ).toBe(false);
});

test("stale origin is refused without bytes, and isolation loss fences later turns", async () => {
  const h = await harness();
  await start(h);
  const stale: EffectContext = { ...effectContext(h.identity), connEpoch: 99 };
  expect((await h.lifecycle.send({ text: "bad" }, stale)).ok).toBe(false);
  h.isolation.ready = false;
  expect((await h.lifecycle.send({ text: "bad" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.write.frames()).toHaveLength(3);
});

test("a response from another epoch never establishes the thread", async () => {
  const h = await harness();
  const starting = h.lifecycle.start(effectContext(h.identity));
  await h.waitWrites(3);
  h.receive({ id: "lifecycle:0", result: threadResponse }, { ...h.source(), connEpoch: 99 });
  expect((await starting).ok).toBe(false);
  expect(h.events).toEqual([]);
  expect(h.errors).toContain("invalid_journal_source");
});

test.each(["declined", "unrecognized"])("item status %s never becomes completed", async (status) => {
  const h = await harness();
  await start(h);
  await h.lifecycle.send({ text: "first" }, effectContext(h.identity));
  h.receive({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1", status: "inProgress" } } });
  h.receive({
    method: "item/completed",
    params: { threadId: "thread-1", turnId: "turn-1", item: { id: "item-1", type: "commandExecution", status } },
  });
  expect(h.events.at(-1)).toMatchObject({
    type: "item.completed",
    status: status === "declined" ? "declined" : "unknown",
  });
  h.transport.close();
});

test("runtime isolation loss emits a fixed error and fences all subsequent work", async () => {
  const h = await harness();
  await start(h);
  h.isolation.observe = () => {
    h.isolation.ready = false;
    return Promise.resolve(true);
  };
  h.receive({ method: "hook/started", params: { message: "synthetic-secret" } });
  expect((await h.lifecycle.send({ text: "bad" }, effectContext(h.identity))).ok).toBe(false);
  expect(h.events.at(-1)).toMatchObject({ type: "session.error", detail: "isolation_broken", recoverable: false });
  expect(h.write.frames()).toHaveLength(3);
  expect(JSON.stringify(h.events)).not.toContain("synthetic-secret");
});

test("journal routing registers a server request before its immediate decline", async () => {
  const h = await harness();
  const answer = Promise.withResolvers<boolean>();
  const bridge = new JournalRpc(h.transport, h.identity, (frame) => {
    if (frame.kind === "request")
      void h.transport
        .respond(frame.id, { action: "decline", content: null, _meta: null }, effectContext(h.identity))
        .then((result) => answer.resolve(result.ok));
  });
  bridge.receive('{"id":0,"method":"mcpServer/elicitation/request","params":{}}', h.source());
  expect(await answer.promise).toBe(true);
  expect(h.write.frames().at(-1)).toEqual({ id: 0, result: { action: "decline", content: null, _meta: null } });
});

test("a known host refusal permits a new effect without resending the refused effect", async () => {
  const h = await harness();
  await start(h);
  h.write.queue({ written: false, reason: "superseded" });
  const ctx = effectContext(h.identity);
  expect((await h.lifecycle.send({ text: "first" }, ctx)).ok).toBe(false);
  expect(h.lifecycle.snapshot().state).toBe("idle");
  expect((await h.lifecycle.send({ text: "retry" }, ctx)).ok).toBe(false);
  expect((await h.lifecycle.send({ text: "new" }, effectContext(h.identity))).ok).toBe(true);
  h.transport.close();
});

test("remote rejection retains its exact journal source without raw error data", async () => {
  const h = await harness();
  const call = h.rpc.submit("turn/start", h.policy.turn("thread-1", "hi"), effectContext(h.identity));
  await call.written;
  const source = h.source();
  h.receive({ id: "lifecycle:0", error: { code: -32600, message: "synthetic-secret" } }, source);
  const result: unknown = await call.response;
  expect(result).toMatchObject({ ok: false, source });
  expect(JSON.stringify(result)).not.toContain("synthetic-secret");
});

test("thread read-only policy does not invent a wire-level network override", async () => {
  const h = await harness();
  expect(h.policy.matchesResponse({ ...threadResponse, sandbox: { type: "readOnly", networkAccess: true } })).toBe(
    true,
  );
  expect(h.policy.turn("thread-1", "hi").sandboxPolicy).toEqual({
    type: "externalSandbox",
    networkAccess: "restricted",
  });
});

test("turn sandbox expectation changes only after a positive write receipt", async () => {
  const h = await harness();
  await start(h);
  const receipt = Promise.withResolvers<Awaited<ReturnType<RecordingWritePort["write"]>>>();
  const write = h.write.write.bind(h.write);
  h.write.write = () => receipt.promise;
  const sending = h.lifecycle.send({ text: "held" }, effectContext(h.identity));
  expect(h.turnExpectations).not.toContain("thread-1");
  receipt.resolve({ written: false, reason: "stale_claim" });
  expect((await sending).ok).toBe(false);
  expect(h.turnExpectations).not.toContain("thread-1");
  h.write.write = write;
  expect((await h.lifecycle.send({ text: "written" }, effectContext(h.identity))).ok).toBe(true);
  expect(h.turnExpectations).toContain("thread-1");
});
