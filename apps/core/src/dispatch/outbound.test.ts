import { test, expect } from "bun:test";

import { encodeRequestKey } from "@talktalk/protocol";

import { startRun } from "../../../../packages/testkit/src/agents/scenarios.ts";
import { script, emit, expectTurnStart } from "../../../../packages/testkit/src/agents/script.ts";
import { type AgentSession, refuse } from "../adapters/contract.ts";
import { tid } from "../authz/testing/builders.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { nextGeneration } from "./domain/owner-commands.ts";
import { move } from "./domain/task-machine.ts";
import { registerOutbound, enqueueAgentSend } from "./outbound.ts";
import { review } from "./review-actions.ts";
import { current, decodeTask, update } from "./rows.ts";
import { registerUnknown } from "./unknown.ts";
import { verifying, sampleCandidate } from "./verification-fixture.ts";

test("INV-DISPATCH-010 only registered dispatch executors perform adapter writes", async () => {
  const sources = new Bun.Glob("**/*.ts");
  const calls = /(?<!\.)\.\s*(?:send|respond|interrupt)\s*\(/g;
  const counts: Record<string, number> = {};
  for (const file of sources.scanSync({ cwd: import.meta.dir })) {
    if (file.endsWith(".test.ts")) continue;
    const code = await Bun.file(import.meta.dir + "/" + file).text();
    const n = code
      .replace(/\bendpoint\.send\([\w.]+, \{ type: "lane\.(?:closeTt|stop)"/g, "hostControl(")
      .match(calls)?.length;
    if (n) counts[file] = n;
  }
  expect(counts).toEqual({ "session-start.ts": 1, "outbound.ts": 3 });
});
test.each(["wait", "cancel", "clear"] as const)("INV-DISPATCH-010 send gate handles %s", async (mode) => {
  const { store, a, registry, command, origin } = await active();
  const key = encodeRequestKey(a.laneId, 1, 2);
  try {
    const run = await startRun(
      "in-process",
      script("send", [emit("session/started", { sessionId: "s" }), expectTurnStart(1, "fix")]),
      { identity: origin },
    );
    await run.log.until("session.started");
    registerOutbound(
      registry,
      {
        redactor: new Redactor(),
        live: new Map([[a.attemptId, run.session]]),
        start: async () => ({ ok: true, value: run.session }),
      },
      { deliver: async () => "no_waiter" },
      { unknown: () => ({}), result: () => ({}) },
    );
    const r = await store.commit(command("queue"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("No task");
      const effect =
        mode === "clear"
          ? enqueueAgentSend(t, "answer", { key, answer: { kind: "decision", decision: "accept", requestKey: key } })
          : enqueueAgentSend(t, "turn", { key: "fix", text: "fix" });
      return { result: {}, effects: [effect], ...update(t, a, "fixture", { requests: [{ key }] }) };
    });
    expect(r.ok).toBe(true);
    const change = await store.commit(command("transition"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("No task");
      return {
        result: {},
        ...update(t, move(a, mode === "cancel" ? "cancelled" : "waiting_approval"), "fixture", { requests: [] }),
      };
    });
    expect(change.ok).toBe(true);
    const worker = new OutboxWorker(store, { id: "test" });
    await worker.drain();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    expect(
      store.outbox.rows().find((effect) => effect.type === (mode === "clear" ? "agent.answer" : "agent.turn")),
    ).toMatchObject({
      class: "once",
      serialKey: "attempt:" + a.attemptId,
      status: mode === "wait" ? "done" : "superseded",
    });
    expect(run.writes.writes).toHaveLength(mode === "wait" ? 1 : 0);
    expect(registry.effectClass("agent.interrupt")).toBe("idempotent");
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-010 prior generation rejected even with same control and mandate versions", async () => {
  const { store, a, command } = await active();
  try {
    const queued = await store.commit(command("stale"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("No attempt");
      return {
        result: {},
        effects: [
          enqueueAgentSend({ ...t, a: { ...a, generation: a.generation + 1 } }, "turn", {
            key: "stale",
            text: "stale",
          }),
        ],
      };
    });
    expect(queued.ok).toBe(true);
    const row = store.outbox.claimable()[0];
    if (!row) throw new Error("No effect");
    const epoch = await store.outbox.claim(row.id, "w", 1000);
    expect(await store.outbox.markInFlight(row.id, epoch ?? 0, "w")).toEqual({ ok: false, reason: "superseded" });
  } finally {
    store.close();
  }
});

test.each(["fix", "sendBack"])("INV-DISPATCH-006 definitive %s turn refusal clears the pending turn", async (mode) => {
  const { store, registry, report, command, a, read } = await verifying();
  const worker = new OutboxWorker(store, { id: "turn-failure" });
  try {
    registerOutbound(
      registry,
      {
        redactor: new Redactor(),
        live: new Map(),
        start: async () => {
          throw new Error("unexpected");
        },
      },
      { deliver: async () => "no_waiter" },
      { unknown: () => ({}), result: () => ({}) },
    );
    if (mode === "fix") await report("code_fail");
    else {
      await report("pass");
      expect(
        (await store.commit(command("task.sendBack"), review(a.taskId, { type: "sendBack", note: "revise" }))).ok,
      ).toBe(true);
    }
    expect(read()?.fields["turnPending"]).toBe(true);
    worker.start();
    await worker.idle();
    expect(
      store.outbox
        .rows()
        .filter((r) => r.type === "agent.turn")
        .map((r) => r.status),
    ).toEqual(["failed"]);
    expect(read()).toMatchObject({
      state: "failed",
      reason: "agent_exit",
      fields: { turnPending: false, sessionEnded: true, evidence: { candidate: sampleCandidate } },
    });
    expect(store.outbox.rows().filter((r) => r.type === "dispatch.stop")).toHaveLength(1);
  } finally {
    worker.stop();
    store.close();
  }
});

function unexpected(): never {
  throw new Error("Unexpected session method or retry");
}

const closeReasons = ["write_timeout", "stdout_eof", "unterminated_frame", "connection_closed", "rpc_timeout"] as const;
const beforeWrite = ["session_closed", "lifecycle_closed"] as const;
type SendCase =
  | (typeof closeReasons)[number]
  | (typeof beforeWrite)[number]
  | "no_lane_host"
  | "no_waiter"
  | "host_response_refused"
  | "outcome_unknown"
  | "response_write_unknown"
  | "write_outcome_unknown";

async function sendOnce(outcome: SendCase, expected: "failed" | "unknown", asResponse = false) {
  const f = await active();
  const { a, registry, ports, origin, command, path } = f;
  let store = f.store;
  const calls: string[] = [];
  const response = asResponse || outcome === "response_write_unknown" || outcome === "host_response_refused";
  const delivery = outcome === "no_lane_host" || outcome === "no_waiter" || outcome === "outcome_unknown";
  const turn = !response && !delivery;
  const session: AgentSession = {
    identity: origin,
    async send() {
      calls.push("send");
      return refuse("transport_lost", outcome);
    },
    async respond() {
      calls.push("respond");
      return refuse(outcome === "host_response_refused" ? "invalid_origin" : "transport_lost", outcome);
    },
    interrupt: unexpected,
    resume: unexpected,
    close: unexpected,
    snapshot: unexpected,
  };
  const method = turn ? "send" : response ? "respond" : "deliver";
  const type = turn ? "agent.turn" : "agent.answer";
  const rows = () => store.outbox.rows().filter((row) => row.type === type);
  const task = () => decodeTask(store.snapshot(["tasks"]).rows[0])?.a;
  const drain = async () => {
    const worker = new OutboxWorker(store, { id: "answer" });
    await worker.drain();
    await worker.idle();
    expect(worker.failures).toEqual([]);
  };
  try {
    registerOutbound(
      registry,
      { redactor: new Redactor(), live: new Map([[a.attemptId, session]]), start: unexpected },
      {
        async deliver() {
          if (!delivery) return unexpected();
          calls.push("deliver");
          return outcome;
        },
      },
      { unknown: registerUnknown(registry, 50), result: () => ({}) },
    );
    const callId = tid("call", 1),
      requestKey = encodeRequestKey(a.laneId, 1, 2);
    const key = response ? requestKey : callId;
    if (!turn) {
      const opened = await store.commit(command("open"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("Missing attempt");
        return {
          result: {},
          ...update(t, move(a, "blocked", "owner_input"), "fixture", {
            requests: [{ key, kind: "question", owner: true, questionId: tid("question", 1) }],
            reviewItemsOpen: 1,
          }),
        };
      });
      expect(opened.ok).toBe(true);
    }
    const result = await store.commit(command("queue"), (ctx) => {
      const t = current(ctx, a.taskId);
      if (!t) throw new Error("Missing attempt");
      const effect = turn
        ? enqueueAgentSend(t, "turn", { key: "turn", text: "fix" })
        : enqueueAgentSend(
            t,
            "answer",
            response
              ? { key, answer: { kind: "answers", requestKey, answers: { question: ["ok"] } } }
              : { key, callId, value: { answer: { text: "ok" } } },
          );
      return { result: {}, ...(turn ? update(t, a, "fixture", { turnPending: true }) : {}), effects: [effect] };
    });
    expect(result.ok).toBe(true);
    await drain();
    expect(calls).toEqual([method]);
    expect(rows()).toHaveLength(1);
    if (expected === "failed") {
      expect(rows()[0]).toMatchObject({ status: "failed", result: outcome, attempts: 1 });
      return;
    }
    expect(rows()[0]).toMatchObject({ status: "unknown", class: "once", attempts: 1 });
    expect(task()?.state).toBe(turn ? "running" : "blocked");
    const id = rows()[0]?.id;
    await drain();
    store.close();
    store = Store.open({ path, ports, registry });
    await runRecovery(store);
    await drain();
    expect(task()?.state).toBe(turn ? "running" : "blocked");
    ports.time.advance(51);
    await store.settled();
    const lost = task();
    if (!lost) throw new Error("Missing task");
    expect(lost).toMatchObject({ state: "outcome_unknown", reason: "lost_contact" });
    expect(nextGeneration(lost, "owner", "retry", unexpected)).toMatchObject({
      reject: { code: "invalid_transition" },
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ id, status: "unknown", attempts: 1 });
    expect(calls).toEqual([method]);
  } finally {
    store.close();
  }
}

test.each([
  ["connection_closed", "failed"],
  ["write_outcome_unknown", "unknown"],
] as const)("INV-OUTBOX-002 session response matches approval delivery for %s", async (reason, status) =>
  sendOnce(reason, status, true),
);
test.each(closeReasons)(
  "MED-6 INV-OUTBOX-002 in-flight turn lost to %s stays unknown through recovery",
  async (outcome) => sendOnce(outcome, "unknown"),
);
test.each(beforeWrite)("MED-6 INV-DISPATCH-010 %s refuses a turn before writing", async (outcome) =>
  sendOnce(outcome, "failed"),
);
test.each(["outcome_unknown", "response_write_unknown", "write_outcome_unknown"] as const)(
  "INV-OUTBOX-002 %s stays unknown across drains and recovery",
  async (outcome) => sendOnce(outcome, "unknown"),
);
test.each(["no_lane_host", "no_waiter", "host_response_refused"] as const)(
  "INV-DISPATCH-010 not sent: %s is a definitive refusal",
  async (outcome) => sendOnce(outcome, "failed"),
);
