import { expect, test } from "bun:test";

import { effectContext } from "../../../../../packages/testkit/src/agents/ports.ts";
import { IsolationGate } from "./isolation-gate.ts";
import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";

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
