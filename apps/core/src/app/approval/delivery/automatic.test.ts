import { expect, test } from "bun:test";

import { refuse } from "../../../adapters/contract.ts";
import { deadlineHandler } from "../../../store/outbox-rules.ts";
import { startStore } from "../../../store/recovery.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { authorize } from "../answer/authority.ts";
import { ask, effects, entryFor } from "../testing/actions.ts";
import { fixture, opened, origin } from "../testing/fixture.ts";
import { ack, flight } from "../testing/journal.ts";
import { choose, items, network } from "../testing/owner.ts";
import { registerRecovery } from "./recover.ts";

test.each(["mandate", "deadline", "crash", "deny"])(
  "INV-APPROVAL-005: automatic %s failure returns the open request to the owner",
  async (mode) => {
    const event = opened();
    const h = await fixture(() => ({
      identity: origin,
      snapshot() {
        throw Error();
      },
      async respond(_answer, ctx) {
        if (mode === "mandate") {
          const grant = await choose(s, "allow_for_task", opened(42).requestKey);
          if (!grant.ok) throw Error();
          const gate = await authorize(
            s,
            { ...entryFor(event, "pwd"), state: "queued", authorizedDecision: "accept" },
            ctx,
          );
          refused = !gate.ok;
        }
        return refuse("invalid_origin", "failed");
      },
    }));
    let s = h.store,
      refused = false;
    try {
      await ask(s, mode === "deny" ? "echo hello" : "pwd");
      expect(items(s)).toHaveLength(0);
      if (mode === "deadline" || mode === "crash") {
        const sent = await flight(s, effects(h)[0]);
        if (!sent.ok) throw Error();
        if (mode === "deadline") {
          h.ports.time.advance(15000);
          const expired = await s.commitInternal(
            { name: "effect.deadline", commandId: h.ports.ids.id("cmd"), actor: "module:worker", args: {} },
            deadlineHandler(s.registry, sent.row.id, sent.row.claimEpoch),
          );
          expect(expired.ok).toBe(true);
        } else {
          s.close();
          registerRecovery(h.registry, () => h.ports.ids.id("cmd"));
          s = await startStore(h);
        }
      } else {
        if (mode === "mandate") await network(s, 42);
        const worker = new OutboxWorker(s, { id: "auto" });
        await worker.drain();
        await worker.idle();
        expect(worker.failures).toEqual([]);
        if (mode === "mandate") expect(refused).toBe(true);
      }
      const cards = items(s).filter((i) => "requestKey" in i.origin && i.origin.requestKey === event.requestKey);
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        state: "open",
        displayState: "pending",
        context: { text: expect.stringContaining(mode === "deny" ? "echo" : "pwd") },
      });
      if (mode === "deny") expect(cards[0]?.options.map((opt) => opt.id)).toEqual(["deny"]);
      expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("waiting_approval");
      expect(effects({ ...h, store: s }).filter((r) => r.subject === event.requestKey)).toHaveLength(1);
      await ack(s);
      expect(items(s).find((i) => i.id === cards[0]?.id)?.state).toBe("superseded");
    } finally {
      s.close();
    }
  },
);
