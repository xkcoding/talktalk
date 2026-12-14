import { test, expect } from "bun:test";

import { isIdOf } from "@talktalk/protocol";

import { readCandidate } from "../../../attention/candidate-records.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { choose, items } from "../testing/owner.ts";
import { lost, resend, type Connection } from "./failure.ts";
test.each(["write", "disconnect"])(
  "INV-APPROVAL-003: %s fails visibly and only the owner can resend on the original connection",
  async (how) => {
    const h = await fixture(),
      s = h.store;
    await ask(s);
    await choose(s);
    const worker = new OutboxWorker(s, { id: "worker" });
    if (how === "disconnect") await apply(s, (ctx) => lost(ctx, origin));
    await worker.drain();
    await worker.idle();
    expect(items(s)).toMatchObject([{ displayState: "delivery_failed", state: "open" }]);
    expect(
      s
        .snapshot(["notification_candidates"])
        .records.map(readCandidate)
        .filter((c) => c.status === "pending"),
    ).toMatchObject([{ state: "delivery_failed" }]);
    const id = items(s)[0]?.subject.id;
    if (!isIdOf("approval", id)) throw Error();
    const requestKey = opened().requestKey;
    const live: Connection = () => ({
      identity: origin,
      snapshot: () => ({ state: "turn_active", openItems: [], openRequests: [requestKey], inFlight: [] }),
      async respond() {
        throw Error();
      },
    });
    expect((await resend(s, h.ports.ids.id("cmd"), "lane", id, live)).ok).toBe(false);
    expect(await resend(s, h.ports.ids.id("cmd"), "owner", id, () => undefined)).toMatchObject({
      ok: false,
      error: { code: "stale_origin" },
    });
    expect(effects(h)).toHaveLength(1);
    expect((await resend(s, h.ports.ids.id("cmd"), "owner", id, live)).ok).toBe(true);
    expect(items(s)).toMatchObject([{ displayState: "sending" }]);
    expect(effects(h)).toHaveLength(2);
    s.close();
  },
);
