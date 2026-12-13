import { test, expect } from "bun:test";

import { effects } from "../testing/actions.ts";
import { fixture, opened } from "../testing/fixture.ts";
import { ack, flight } from "../testing/journal.ts";
import { choose, items, network } from "../testing/owner.ts";
test.each(["pending", "queued"])(
  "INV-APPROVAL-002: cleared while %s cannot write or accept a later answer",
  async (state) => {
    const h = await fixture(),
      s = h.store;
    await network(s);
    if (state === "queued") await choose(s);
    await ack(s);
    await ack(s);
    if (state === "queued") {
      expect(await flight(s, effects(h)[0])).toEqual({ ok: false, reason: "superseded" });
      expect(effects(h)[0]?.status).toBe("superseded");
    } else expect(effects(h)).toHaveLength(0);
    expect((await choose(s)).ok).toBe(false);
    expect(s.snapshot(["approvals"]).rows).toMatchObject([{ state: "superseded", reason: "cleared" }]);
    expect(items(s)).toMatchObject([{ state: "superseded" }]);
    s.close();
  },
);
test("INV-APPROVAL-002: cleared network peer leaves the first request eligible to send", async () => {
  const h = await fixture(),
    s = h.store;
  await network(s);
  await network(s, 42);
  await choose(s, "allow_once");
  await ack(s, 42);
  expect(items(s).find((i) => "requestKey" in i.origin && i.origin.requestKey === opened(42).requestKey)?.reason).toBe(
    "cleared",
  );
  expect((await flight(s, effects(h)[0])).ok).toBe(true);
  s.close();
});
