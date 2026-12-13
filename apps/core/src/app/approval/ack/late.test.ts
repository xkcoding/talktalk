import { expect, test } from "bun:test";

import { readCandidate } from "../../../attention/candidate-records.ts";
import { deadlineHandler } from "../../../store/outbox-rules.ts";
import { answer } from "../answer/handle.ts";
import { lost } from "../delivery/failure.ts";
import { questionAsked } from "../questions/intake.ts";
import { ask, effects } from "../testing/actions.ts";
import { fixture, apply, origin, opened } from "../testing/fixture.ts";
import { ack, flight, out, resolved } from "../testing/journal.ts";
import { choose, items } from "../testing/owner.ts";
import { observe } from "./journal.ts";

test.each(["lost", "deadline", "completed", "clear", "out-first", "question", "auto"])(
  "INV-APPROVAL-003 INV-OUTBOX-002: late journal evidence after %s",
  async (mode) => {
    const h = await fixture(),
      s = h.store;
    try {
      if (mode === "question") {
        await apply(s, (ctx) =>
          questionAsked(ctx, {
            ...opened(),
            type: "question.asked",
            questions: [{ id: "q", text: "Use staging?", options: ["yes", "no"] }],
          }),
        );
        const item = items(s)[0];
        if (!item) throw Error();
        expect(
          (await answer(s, h.ports.ids.id("cmd"), "owner", { attentionId: item.id, answer: { optionId: "option0" } }))
            .ok,
        ).toBe(true);
      } else if (mode === "auto") await ask(s, "pwd");
      else {
        await ask(s);
        expect((await choose(s, "allow_once")).ok).toBe(true);
      }
      const sent = await flight(s, effects(h)[0]);
      if (!sent.ok) throw Error();
      const row = sent.row;
      if (mode === "out-first") await out(s, row);
      if (mode === "lost") await apply(s, (ctx) => lost(ctx, origin));
      else {
        h.ports.time.advance(15000);
        const result = await s.commitInternal(
          { name: "effect.deadline", commandId: h.ports.ids.id("cmd"), actor: "module:worker", args: {} },
          deadlineHandler(s.registry, row.id, row.claimEpoch),
        );
        expect(result.ok).toBe(true);
        expect(s.outbox.row(row.id)?.status).toBe("unknown");
      }
      expect(items(s)[0]?.displayState).toBe(mode === "auto" ? "pending" : "delivery_failed");
      if (mode !== "clear" && mode !== "out-first") {
        await out(s, { ...row, claimEpoch: row.claimEpoch + 1 });
        await out(s, row);
      }
      if (mode === "completed")
        await apply(s, (ctx) =>
          observe(ctx, {
            ...resolved(),
            type: "item.completed",
            turnId: "turn",
            itemId: "item_41",
            status: "completed",
            vendorStatus: "completed",
          }),
        );
      else await ack(s);
      const outcome =
        mode === "question" ? "answered" : mode === "clear" || mode === "auto" ? "superseded" : "allowed_once";
      expect(s.snapshot(["approvals", "questions"]).rows[0]?.state).toBe(outcome);
      expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
      expect(items(s)[0]?.reason).not.toBe("agent_disconnected");
      expect(items(s).filter((i) => i.state === "open")).toHaveLength(0);
      expect(
        s
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .filter((c) => c.status === "pending"),
      ).toHaveLength(0);
      if (mode !== "lost") expect(s.outbox.row(row.id)?.status).toBe(mode === "clear" ? "failed" : "done");
      await ack(s);
      expect(effects(h)).toHaveLength(1);
    } finally {
      s.close();
    }
  },
);
