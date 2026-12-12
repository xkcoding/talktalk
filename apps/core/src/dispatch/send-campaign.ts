import { encodeRequestKey } from "@talktalk/protocol";

import type { EffectContext, WritePort } from "../adapters/contract.ts";
import { capabilities } from "../authz/testing/builders.ts";
import { Interleaver, forEachSeed, seeds } from "../kernel/interleave.ts";
import { Redactor } from "../secrets/redaction.ts";
import { runRecovery } from "../store/recovery.ts";
import type { Writes } from "../store/types.ts";
import { cancel, registerStop } from "./cancel.ts";
import { createTask } from "./dispatch-txn.ts";
import { repair } from "./domain/fix-rounds.ts";
import { move } from "./domain/task-machine.ts";
import { fixture, request, releaseCampaignStore } from "./fixture.ts";
import { enqueueAgentSend, registerOutbound } from "./outbound.ts";
import { current, decodeTask, update, type Current } from "./rows.ts";
import { sendContext } from "./session-start.ts";
import { repairTurn } from "./verification-port.ts";
import { registerFence } from "./worktree.ts";

type RecordingPort = WritePort & { readonly writes: readonly { readonly ctx: EffectContext }[] };
const batch = () =>
  fixture({ volatileForTests: true }, (registry) => {
    registerFence(registry);
    registerStop(registry, async () => {});
    registerOutbound(
      registry,
      {
        live: new Map(),
        redactor: new Redactor(),
        start: async () => {
          throw new Error("unexpected start");
        },
      },
      { deliver: async () => "no_waiter" },
      { unknown: () => ({}), result: () => ({}) },
    );
  });
const config = { repo: "/fixture/repo", capabilities: capabilities() };
const base = { targetBranch: "main", baseSha: "a".repeat(40), validateDigest: "sha256:" + "b".repeat(64) };

export async function interleave(createAgent: () => RecordingPort) {
  const counts = { writes: 0, retries: 0, violations: 0, superseded: 0, blocked: 0, fenced: 0 };
  let f = await batch(),
    size = 0;
  try {
    const runs = await forEachSeed(seeds(5000), async (seed) => {
      // Independent task and serial key per schedule. Bound history scanned at each boot.
      if (size === 16) {
        releaseCampaignStore(f.store);
        f = await batch();
        size = 0;
      }
      size++;
      const { store, command } = f,
        { outbox } = store,
        agent = createAgent(),
        scheduler = new Interleaver(seed);
      const req = { ...request, changeId: "case-" + seed };
      const started = await store.commit(command("task.dispatch"), createTask(req, base, config));
      if (!started.ok) throw new Error(started.error.message);
      const task = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.fields["changeId"] === req.changeId));
      if (!task) throw new Error("missing task");
      const { taskId, laneId, attemptId } = task.a,
        key = encodeRequestKey(laneId, 1, 2),
        serialKey = "attempt:" + attemptId;
      const apply = async (name: string, decide: (t: Current) => Writes) => {
        const result = await store.commit(command(name), (ctx) => {
          const t = current(ctx, taskId);
          if (!t) throw new Error("missing attempt");
          return { result: {}, ...decide(t) };
        });
        if (!result.ok) throw new Error(result.error.message);
      };
      await apply("ready", (t) => ({
        ...update(t, move(t.a, "running"), "fixture", { requests: [{ key }], connEpoch: 1 }),
        supersede: [{ serialKey, reason: "mock_setup", decider: "fixture" }],
      }));
      const answer = (t: Current) =>
        enqueueAgentSend(t, "answer", { key, answer: { kind: "decision", decision: "accept", requestKey: key } });
      const first = f.ports.ids.id("effect"),
        second = f.ports.ids.id("effect");
      await apply("queue", (t) => ({
        effects: [
          { ...answer(t), id: first },
          { ...enqueueAgentSend(t, "turn", { key: "later", text: "fix" }), id: second },
        ],
      }));
      const epoch = await outbox.claim(first, "w", 1000);
      if (!epoch || (await outbox.claim(second, "w2", 1000)) !== undefined) throw new Error("serial key bypassed");
      counts.blocked++;
      let revoked = false,
        cleared = false,
        seen = 0,
        terminal = false;
      const deliver = async (id: typeof first, claim: number) => {
        const result = await outbox.markInFlight(id, claim, "w");
        if (!result.ok) {
          if (outbox.row(id)?.reason === "precondition_failed") counts.fenced++;
          return;
        }
        const { row } = result;
        const { ctx } = sendContext({ ...row, attempt: row.attempts });
        await agent.write(row.type, ctx);
      };
      scheduler.spawn("admit answer", () => deliver(first, epoch));
      scheduler.spawn("owner answer", async () => {
        const claim = await outbox.claim(first, "w", 1000);
        if (claim) await deliver(first, claim);
      });
      scheduler.spawn("admit next", async () => {
        const claim = await outbox.claim(second, "w", 1000);
        if (claim) await deliver(second, claim);
      });
      scheduler.spawn("request cleared", async () => {
        cleared = true;
        await apply("clear", (t) => (t.a.attemptId === attemptId ? update(t, t.a, "fixture", { requests: [] }) : {}));
      });
      const checkSuperseded = () => {
        for (const id of [first, second]) {
          const r = outbox.row(id);
          if (!r || r.status === "pending" || r.status === "claimed") throw new Error("old send survived supersession");
          if (r.status === "superseded") counts.superseded++;
        }
      };
      scheduler.spawn("cancel", async () => {
        const result = await store.commit(command("task.cancel"), cancel(taskId));
        if (result.ok) {
          revoked = true;
          terminal = true;
          checkSuperseded();
        }
      });
      for (const host of [false, true])
        scheduler.spawn(host ? "host restart" : "agent exit", async () => {
          if (terminal) return;
          await apply("loss", (t) =>
            update(
              t,
              host ? move(t.a, "outcome_unknown", "lane_host_lost") : move(t.a, "failed", "agent_exit"),
              "fixture",
            ),
          );
          terminal = true;
        });
      scheduler.spawn("core restart", async () => {
        await runRecovery(store);
      });
      scheduler.spawn("verification result", async () => {
        if (!terminal && cleared)
          await apply("code.fail", (t) => repairTurn(t, repair(move(t.a, "verifying"), "code_fail", 2, true), "fix"));
      });
      scheduler.spawn("retry", async () => {
        const row = store.snapshot(["tasks"]).rows.find((r) => r.id === taskId);
        if (row?.state !== "failed" && row?.state !== "outcome_unknown") return;
        const action = row.state === "failed" ? "retry" : "redispatch";
        const r = await store.commit(command(action), createTask(req, base, config, { taskId, action }));
        if (!r.ok) throw new Error(r.error.message);
        counts.retries++;
        revoked = true;
        checkSuperseded();
      });
      while (await scheduler.step()) {
        for (const msg of agent.writes.slice(seen)) {
          counts.writes++;
          if (revoked || terminal || msg.ctx.attempt.attemptId !== attemptId || (cleared && msg.ctx.outboxId === first))
            counts.violations++;
        }
        seen = agent.writes.length;
        if (outbox.inFlight().filter((r) => r.serialKey === serialKey).length > 1 || counts.violations)
          throw new Error(scheduler.trace.join(","));
      }
    });
    return { runs, ...counts };
  } finally {
    releaseCampaignStore(f.store);
  }
}
