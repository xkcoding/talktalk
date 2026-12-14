import { test, expect } from "bun:test";

import { encodeRequestKey } from "@talktalk/protocol";

import { AT, template, scope, execAction, tid } from "../authz/testing/builders.ts";
import { applyLaneRecord } from "../lanes/endpoint/apply.ts";
import { Redactor } from "../secrets/redaction.ts";
import { active } from "./active-fixture.ts";
import { move } from "./domain/task-machine.ts";
import { journalSink, ttHandler } from "./inbound.ts";
import { registerWaiting, requestHooks, closeRequest } from "./requests.ts";
import { current, update } from "./rows.ts";

test.each(["allow", "deny", "owner", "missing"])("INV-DISPATCH-010 route through authorization: %s", async (mode) => {
  const argv = mode === "allow" ? ["pwd"] : ["git", "status"];
  const policy = template({
    scope: scope({ exec: { allow: mode === "allow" ? [argv] : [], deny: mode === "deny" ? [argv] : [] } }),
  });
  const { store, origin, read } = await active(policy);
  try {
    const { laneId, connEpoch } = origin;
    const requestKey = encodeRequestKey(laneId, 1, 3);
    const hooks = requestHooks(
      new Redactor(),
      () => execAction(argv, { cwd: "/fixture/repo.worktrees/example-g1" }),
      mode === "owner" ? () => ({ writes: {} }) : undefined,
    );
    const sink = journalSink(
      (_laneId, _line, journalOffset) => ({
        type: "request.opened",
        method: "exec",
        kind: "command",
        action: { kind: "exec" },
        origin,
        requestKey,
        request: { laneId, connEpoch, rpcId: 3 },
        observedAt: AT,
        source: { kind: "journal", laneId, connEpoch, journalOffset },
      }),
      hooks,
    );
    expect(
      (
        await applyLaneRecord(
          store,
          laneId,
          { offset: 0, dir: "in", line: "request", connEpoch, at: { wallMs: 0, monoMs: 0 } },
          sink,
        )
      ).kind,
    ).toBe("applied");
    if (mode === "owner") {
      expect(read()).toMatchObject({ state: "waiting_approval", fields: { requestKey, reviewItemsOpen: 1 } });
      expect(store.outbox.claimable()).toHaveLength(0);
    } else {
      expect(store.outbox.claimable()[0]).toMatchObject({
        type: "agent.answer",
        payload: { answer: { decision: mode === "allow" ? "accept" : "decline", requestKey } },
      });
      expect(store.auditTrail("dispatch.request", requestKey)[0]).toMatchObject(
        mode === "missing"
          ? { reason: "approval_relay_unavailable", decider: "code" }
          : { reason: mode, decider: expect.stringMatching(/^rule:/) },
      );
    }
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-002 tt ask publishes origin until its own answer is delivered", async () => {
  const { store, origin, read, ports, command, registry } = await active();
  registerWaiting(registry);
  try {
    const callId = ports.ids.id("call"),
      questionId = tid("question", 1);
    const hooks = requestHooks(
      new Redactor(),
      () => undefined,
      () => ({ writes: {}, questionId }),
    );
    const tt = ttHandler(store, "/control", hooks);
    expect(
      await tt(origin.laneId, { ...origin, callId, type: "lane.tt", op: "ask", args: { question: "Use v2?" } }),
    ).toBe("deferred");
    expect(read()).toMatchObject({ state: "blocked", reason: "owner_input", fields: { questionId } });
    await store.commit(command("question.closed"), (ctx) => {
      const t = current(ctx, origin.taskId);
      if (!t) throw new Error("missing");
      return { result: {}, ...closeRequest(t, callId) };
    });
    expect(read()?.state).toBe("running");
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-002 repeated question to approval transitions each publish the current origin", async () => {
  const { store, a, command, ports, registry, read } = await active();
  registerWaiting(registry);
  try {
    for (const n of [1, 2]) {
      const key = encodeRequestKey(a.laneId, 1, n);
      const callId = ports.ids.id("call");
      const result = await store.commit(command("fixture"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return {
          result: {},
          ...update(t, move(t.a, "blocked", "owner_input"), "fixture", {
            requests: [
              { owner: true, key: callId, kind: "question" },
              { owner: true, key, kind: "approval" },
            ],
          }),
        };
      });
      expect(result.ok).toBe(true);
      for (const ref of [callId, key]) {
        const closed = await store.commit(command("close"), (ctx) => {
          const t = current(ctx, a.taskId);
          if (!t) throw new Error("missing");
          return { result: {}, ...closeRequest(t, ref) };
        });
        expect(closed.ok).toBe(true);
        ports.time.advance(1);
        await store.settled();
        expect(read()?.state).toBe(ref === callId ? "waiting_approval" : "running");
      }
    }
  } finally {
    store.close();
  }
});
