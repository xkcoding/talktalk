import { expect, test } from "bun:test";

import { refuse } from "../../../adapters/contract.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { lost } from "../delivery/failure.ts";
import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin } from "../testing/fixture.ts";
import { flight, out, ack } from "../testing/journal.ts";
import { choose, items } from "../testing/owner.ts";
test.each(["ack", "clear", "timeout", "encoding", "lost"])(
  "INV-APPROVAL-004: %s preserves normalized action and deciders",
  async (how) => {
    const h = await fixture(() => ({
        identity: origin,
        snapshot() {
          throw Error();
        },
        async respond() {
          return refuse("unsupported", "encoding");
        },
      })),
      s = h.store;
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
    await ask(s);
    const id = items(s)[0]?.subject.id;
    if (!id) throw Error();
    if (how === "timeout") {
      h.ports.time.advance(10);
      await s.settled();
    } else if (how === "clear") await ack(s);
    else {
      await choose(s, how === "encoding" ? "allow_once" : "deny");
      if (how === "lost") await apply(s, (ctx) => lost(ctx, origin));
      else if (how === "encoding") {
        const worker = new OutboxWorker(s, { id: "encoding" });
        await worker.drain();
        await worker.idle();
        expect(items(s)[0]?.displayState).toBe("delivery_failed");
      } else {
        const sent = await flight(s, effects(h)[0]);
        if (!sent.ok) throw Error();
        await out(s, sent.row);
        await ack(s);
      }
    }
    const trail = s.auditTrail("approval", id);
    expect(trail.map((r) => r.decider)).toEqual([
      expect.stringMatching(/^rule:/),
      ...(how === "timeout"
        ? ["timer"]
        : how === "clear"
          ? ["agent"]
          : ["owner", how === "ack" ? "agent" : "code:relay." + (how === "lost" ? "disconnected" : "write_failed")]),
    ]);
    for (const row of trail) expect(row.refs["action"]).toMatchObject({ argv: ["git", "push", "origin", "change/X"] });
    s.close();
  },
);
