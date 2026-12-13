import { expect, test } from "bun:test";

import { effectContext } from "../../../../../packages/testkit/src/agents/ports.ts";
import { virtualClock } from "../../../../../packages/testkit/src/agents/ports.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";
import { CodexRequests } from "./requests.ts";

test("runtime isolation is fenced synchronously before asynchronous request persistence", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  h.isolation.observe = () => {
    h.isolation.ready = false;
    return Promise.resolve(true);
  };
  const receiving = h.receive({ method: "hook/started", params: {} });
  expect(h.lifecycle.workReady).toBe(false);
  await receiving;
  expect((await h.session.send({ text: "forbidden" }, effectContext(h.identity))).ok).toBe(false);
});

test("C2 respond uses exact current authorization and emits its typed request ID once", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  const answer = { kind: "decision", requestKey: entry.requestKey, decision: "accept" } as const;
  const ctx = approvalContext(h.identity, entry.requestKey);
  expect((await h.session.respond(answer, ctx)).ok).toBe(true);
  expect(h.write.frames().at(-1)).toEqual({ id: 0, result: { decision: "accept" } });
  expect((await h.session.respond(answer, ctx)).ok).toBe(false);
});

test("C13 authorization mismatch emits no response and close remains idempotent", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0];
  if (entry === undefined) throw new Error("fixture_request_missing");
  h.control.answersCurrent = false;
  const count = h.write.attempts.length;
  expect(
    (
      await h.session.respond(
        { kind: "decision", requestKey: entry.requestKey, decision: "accept" },
        approvalContext(h.identity, entry.requestKey),
      )
    ).ok,
  ).toBe(false);
  expect(h.write.attempts).toHaveLength(count);
  await h.session.close();
  await h.session.close();
  expect(h.events.filter((event) => event.type === "session.error")).toHaveLength(1);
});

test("approval for another thread is declined and closes the session", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  await h.receive({
    id: 71,
    method: "item/commandExecution/requestApproval",
    params: { threadId: "wrong", turnId: "turn", command: "echo ok", cwd: "/lane" },
  });
  expect(h.write.frames().at(-1)).toEqual({ id: 71, result: { decision: "decline" } });
  expect(h.transport.closed).toBe(true);
  expect(h.order).toContain("host-stop");
});
test("lifecycle protocol errors close transport, stop host and flag later requests", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  await h.receive({
    method: "turn/started",
    params: { threadId: "wrong", turn: { id: "turn", status: "inProgress" } },
  });
  expect(h.transport.closed).toBe(true);
  expect(h.order).toContain("host-stop");
  const before = h.events.length;
  await h.receive({
    id: 99,
    method: "item/fileChange/requestApproval",
    params: { threadId: "thread", turnId: "turn" },
  });
  expect(h.events.length).toBeGreaterThan(before);
  expect(h.events.at(-1)).toMatchObject({ type: "session.error", code: "protocol_error" });
});

test("real session transport permits decline after a host-refused accept", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0]!;
  h.write.queue({ written: false, reason: "stale_claim" });
  expect(
    (
      await h.session.respond(
        { kind: "decision", requestKey: entry.requestKey, decision: "accept" },
        approvalContext(h.identity, entry.requestKey),
      )
    ).ok,
  ).toBe(false);
  h.control.decision = "decline";
  expect(
    (
      await h.session.respond(
        { kind: "decision", requestKey: entry.requestKey, decision: "decline" },
        approvalContext(h.identity, entry.requestKey),
      )
    ).ok,
  ).toBe(true);
  expect(h.write.frames().at(-1)).toEqual({ id: 0, result: { decision: "decline" } });
});

test("every elicitation in the lifecycle closing window is declined", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const gate = new IsolationGate(
    {
      scheduler: h.scheduler,
      rpc: { request: async () => ({ ok: true, value: {} }) },
      decline: (id, result) => h.transport.respond(id, result, effectContext(h.identity)),
      stop: () => {},
    },
    "/lane",
  );
  h.isolation.observe = (frame) => gate.observe(frame);
  h.lifecycle.close();
  await Promise.all([41, 42].map((id) => h.receive({ id, method: "mcpServer/elicitation/request", params: {} })));
  expect(h.write.frames().slice(-2)).toEqual([
    { id: 41, result: { action: "decline", content: null, _meta: null } },
    { id: 42, result: { action: "decline", content: null, _meta: null } },
  ]);
});

test.each(["close", "eof", "exit"] as const)("%s terminalizes pending requests exactly once", async (ending) => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0]!;
  if (ending === "eof") h.session.eof();
  if (ending === "exit") h.session.exit(1, null);
  await h.session.close();
  await h.session.close();
  expect(h.session.snapshot().openRequests).toEqual([]);
  expect(h.store.events.filter((e) => e.type === "request.resolved")).toEqual([
    expect.objectContaining({
      type: "request.resolved",
      requestKey: entry.requestKey,
      resolution: "cleared",
      vendor: "abandoned_session_ended",
    }),
  ]);
  expect(h.book.lookup(entry.requestKey)?.state).toBe("cleared");
});

test("INV-ADAPTER-001: unknown reply is bounded at arrival while an earlier journal commit is held", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const commit = h.store.commit.bind(h.store);
  h.store.commit = async (...args) => {
    entered.resolve();
    await release.promise;
    return commit(...args);
  };
  const opening = h.receive({
    id: 51,
    method: "item/commandExecution/requestApproval",
    params: { threadId: "thread", turnId: "turn", command: "echo ok", cwd: "/lane" },
  });
  await entered.promise;
  const rejected = h.receive({ id: 52, method: "unsupported", params: { threadId: "thread" } });
  try {
    h.scheduler.advance(1000);
    expect(h.write.frames().at(-1)).toEqual({ id: 52, error: { code: -32601, message: "Method not supported" } });
  } finally {
    release.resolve();
    await Promise.all([opening, rejected]);
  }
  const openedAt = h.events.findIndex((e) => e.type === "request.opened");
  const rejectedAt = h.events.findIndex((e) => e.type === "session.error");
  expect(openedAt).toBeGreaterThanOrEqual(0);
  expect(rejectedAt).toBeGreaterThan(openedAt);
  expect(h.session.snapshot().openRequests).toEqual([]);
});

test("session end preserves written response uncertainty across request-store restore", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h, true);
  const entry = h.book.snapshot().requests[0]!;
  await h.session.respond(
    { kind: "decision", requestKey: entry.requestKey, decision: "accept" },
    approvalContext(h.identity, entry.requestKey),
  );
  await h.session.close();
  expect(h.book.lookup(entry.requestKey)).toMatchObject({ state: "ambiguous", endReason: "abandoned_session_ended" });
  const restored = await CodexRequests.open({
    identity: h.identity,
    clock: virtualClock(h.scheduler),
    store: h.store,
    redact: (value) => value,
    onEvent: () => {},
  });
  expect(restored.ok).toBe(true);
  if (!restored.ok) return;
  expect(restored.value.snapshot().ended).toBe(true);
  expect(
    (
      await restored.value.consume(
        { kind: "notification", method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } },
        h.source(),
      )
    ).ok,
  ).toBe(false);
});

test("INV-ADAPTER-001: unknown request cannot wait behind a skills refresh", async () => {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const release = Promise.withResolvers<boolean>();
  h.isolation.observe = (frame) =>
    frame.kind === "notification" && frame.method === "skills/changed" ? release.promise : Promise.resolve(false);
  const refreshing = h.receive({ method: "skills/changed", params: {} });
  const rejected = h.receive({ id: 62, method: "unsupported", params: {} });
  try {
    h.scheduler.advance(1000);
    expect(h.write.frames().at(-1)).toEqual({ id: 62, error: { code: -32601, message: "Method not supported" } });
  } finally {
    release.resolve(false);
    await Promise.all([refreshing, rejected]);
  }
  expect(h.order).toContain("host-stop");
});
