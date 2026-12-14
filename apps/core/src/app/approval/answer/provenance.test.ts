import { expect, test } from "bun:test";

import { decisionResponse } from "../../../adapters/codex/decisions.ts";
import type { RequestEntry } from "../../../adapters/codex/request-state.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { ask, effects, entryFor, env } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { out, ack } from "../testing/journal.ts";
import { choose, network } from "../testing/owner.ts";
import { authorize } from "./authority.ts";

test.each(["rule-allow", "rule-deny", "owner", "timer", "grant"])(
  "INV-APPROVAL-004: %s survives the real delivery gate and renderer",
  async (mode) => {
    const command = mode === "rule-allow" ? "pwd" : mode === "rule-deny" ? "echo hello" : "git push";
    const sent: string[] = [],
      by: string[] = [];
    const destination = { protocol: "https", host: "api.example.com", port: 443 } as const;
    const h = await fixture(() => ({
      identity: origin,
      snapshot() {
        throw Error();
      },
      async respond(answer, ctx) {
        if (answer.kind !== "decision") throw Error();
        const event = opened(answer.requestKey === opened().requestKey ? 41 : 42);
        const entry: RequestEntry = {
          ...entryFor(event, command),
          state: "sending",
          authorizedDecision: answer.decision,
          effect: ctx,
          ...(mode === "grant"
            ? {
                network: true,
                context: {
                  request: {
                    command: "curl -sS https://api.example.com/health",
                    cwd: env.worktree,
                    network: { host: destination.host, protocol: destination.protocol },
                  },
                  redacted: false,
                  problems: [],
                },
              }
            : {}),
        };
        const gate = await authorize(s, entry, ctx);
        if (!gate.ok) return gate;
        by.push(gate.value.by);
        if (mode === "rule-allow") {
          const invalidTimer = decisionResponse(entry, { kind: "decision", decision: "accept", by: "timer" });
          if (invalidTimer.ok) throw Error("timer allowed acceptance");
          const incomplete = decisionResponse({ ...entry, context: { ...entry.context, redacted: true } }, gate.value);
          if (incomplete.ok) throw Error("rule allowed incomplete context");
        }
        const response = decisionResponse(entry, gate.value, destination);
        if (!response.ok) return response;
        sent.push(JSON.stringify(response.value));
        return { ok: true, value: { outboxId: ctx.outboxId, delivery: "accepted_locally" } };
      },
    }));
    const s = h.store;
    async function deliver(id: number) {
      const worker = new OutboxWorker(s, { id: "test" });
      await worker.drain();
      await worker.idle();
      expect(worker.failures).toEqual([]);
      const row = effects(h).at(-1);
      if (!row) throw Error();
      expect(row.status).toBe("done");
      await out(s, row);
      await ack(s, id);
      expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
    }
    try {
      if (mode === "grant") {
        await network(s);
        expect((await choose(s, "allow_for_task")).ok).toBe(true);
        await deliver(41);
        await network(s, 42);
      } else {
        if (mode === "timer")
          await apply(s, () => ({
            changes: [
              {
                op: "update",
                entity: "task",
                id: origin.taskId,
                expectedVersion: 1,
                fields: { approvalTtlMs: 10 },
                decider: "owner",
              },
            ],
          }));
        await ask(s, command);
        if (mode === "owner") expect((await choose(s, "allow_once")).ok).toBe(true);
        if (mode === "timer") {
          h.ports.time.advance(10);
          await s.settled();
        }
      }
      await deliver(mode === "grant" ? 42 : 41);
      expect(sent.at(-1)).toBe(
        JSON.stringify({ decision: mode === "timer" || mode === "rule-deny" ? "decline" : "accept" }),
      );
      expect(by.at(-1)).toBe(mode.startsWith("rule") ? "rule" : mode);
    } finally {
      s.close();
    }
  },
);
