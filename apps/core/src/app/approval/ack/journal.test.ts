import { test, expect } from "bun:test";

import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { ack, flight, out, resolved } from "../testing/journal.ts";
import { choose, network } from "../testing/owner.ts";
import { observe } from "./journal.ts";
test.each(["deny", "allow_for_task", "allow_once"] as const)(
  "INV-APPROVAL-002: %s outcome follows journal write then resolved or item completion",
  async (decision) => {
    const h = await fixture(),
      s = h.store;
    await network(s);
    await choose(s, decision);
    const sent = await flight(s, effects(h)[0]);
    if (!sent.ok) throw Error("send gate");
    await out(s, { ...sent.row, claimEpoch: 9 });
    expect(s.snapshot(["approvals"]).rows[0]?.state).toBe("sending");
    await out(s, sent.row);
    if (decision !== "allow_once") await ack(s);
    await apply(s, (ctx) =>
      observe(ctx, {
        ...resolved(41, 5),
        type: "item.completed",
        turnId: "turn",
        itemId: "item_41",
        status: "declined",
        vendorStatus: "declined",
      }),
    );
    await ack(s);
    expect(s.snapshot(["approvals"]).rows[0]?.state).toBe(
      decision === "deny" ? "denied" : decision === "allow_once" ? "allowed_once" : "allowed_for_task",
    );
    expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
    expect(s.auditTrail("trace", origin.taskId)).toMatchObject([{ to: "declined" }]);
    s.close();
  },
);
test("INV-APPROVAL-002: one acknowledgement does not release a second pending approval", async () => {
  const h = await fixture(),
    s = h.store;
  await ask(s);
  await ask(s, undefined, opened(42));
  await choose(s);
  const sent = await flight(s, effects(h)[0]);
  if (!sent.ok) throw Error();
  await out(s, sent.row);
  await ack(s);
  expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("waiting_approval");
  s.close();
});
