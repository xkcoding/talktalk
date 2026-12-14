import { expect, test } from "bun:test";

import { deadlineHandler } from "../../../store/outbox-rules.ts";
import { startStore } from "../../../store/recovery.ts";
import { registerRecovery } from "../delivery/recover.ts";
import { REQUEST } from "../requests/intake.ts";
import { ask, effects } from "../testing/actions.ts";
import { fixture, apply, opened } from "../testing/fixture.ts";
import { ack, flight, out } from "../testing/journal.ts";
import { choose, items } from "../testing/owner.ts";

test.each(["late accept", "restart", "owner write", "clear"])(
  "INV-OUTBOX-002: owner deny after automatic timeout, %s",
  async (mode) => {
    const h = await fixture();
    let s = h.store;
    try {
      await ask(s, "pwd");
      const sent = await flight(s, effects(h)[0]);
      if (!sent.ok) throw Error();
      const original = sent.row;
      h.ports.time.advance(15000);
      const expired = await s.commitInternal(
        { name: "effect.deadline", commandId: h.ports.ids.id("cmd"), actor: "module:worker", args: {} },
        deadlineHandler(s.registry, original.id, original.claimEpoch),
      );
      expect(expired.ok).toBe(true);
      expect(s.outbox.row(original.id)?.status).toBe("unknown");
      const card = items(s)[0];
      if (!card) throw Error();
      expect((await choose(s, "deny")).ok).toBe(true);
      const replacement = effects(h)[1];
      if (!replacement) throw Error();
      expect(replacement.payload).toMatchObject({ answer: { decision: "decline" } });
      await out(s, { ...original, claimEpoch: original.claimEpoch + 1 });
      const automatic = mode === "late accept" || mode === "restart";
      if (automatic) await out(s, original);
      if (mode === "owner write") {
        const owner = await flight(s, replacement);
        if (!owner.ok) throw Error();
        await out(s, owner.row);
      }
      if (mode === "restart") {
        s.close();
        registerRecovery(h.registry, () => h.ports.ids.id("cmd"));
        s = await startStore(h);
        expect(s.outbox.row(original.id)?.status).toBe("done");
      }
      expect(s.snapshot(["approvals"]).rows[0]?.state).toBe("sending");
      await ack(s);
      await ack(s);
      expect(s.outbox.row(original.id)?.status).toBe(automatic ? "done" : "failed");
      const expected = automatic ? "allowed_once" : mode === "clear" ? "superseded" : "denied";
      expect(s.snapshot(["approvals"]).rows[0]?.state).toBe(expected);
      expect(items(s)[0]?.displayState).toBe(expected);
      expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
      if (automatic) {
        expect(items(s)[0]).toMatchObject({
          state: "answered",
          decider: "rule:mandate.exec.allow",
          context: { text: expect.stringContaining("自动允许已送达") },
        });
        expect(s.snapshot(["approvals"]).rows[0]?.fields).toMatchObject({
          ownerDecision: "deny",
          decision: "allow_once",
          decidedBy: "rule:mandate.exec.allow",
        });
        await apply(s, (ctx) => {
          expect(ctx.record(REQUEST, opened().requestKey)?.fields).toMatchObject({
            answeredOutboxId: original.id,
            decision: "accept",
            state: "resolved",
          });
          return {};
        });
        expect(await flight(s, replacement)).toEqual({ ok: false, reason: "superseded" });
        expect(effects({ ...h, store: s })).toHaveLength(2);
      }
      expect(items(s)[0]?.context.text).not.toContain("未确认");
      expect(items(s)[0]?.context.text).toContain("pwd");
      expect(card.context.text).toContain("拒绝无法撤回已送达的允许");
    } finally {
      s.close();
    }
  },
);
