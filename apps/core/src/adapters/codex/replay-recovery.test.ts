import { expect } from "bun:test";

import { effectContext, testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { Fixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import { activeRecovery, approvalContext, recoveryFixture } from "./recovery-fixture.test.ts";
import { assertFixture } from "./replay-assert.test.ts";

export const recoveryVariants = [
  "interrupt-pending",
  "interrupt-survivor",
  "interrupt-kill",
  "interrupt-queued",
  "interrupt-rpc",
  "interrupt-eof",
  "resume-fresh",
  "resume-mismatch",
  "resume-unknown",
  "resume-live",
] as const;
export async function replayRecovery(fixture: Fixture): Promise<readonly unknown[]> {
  const variant = fixture.manifest.scenario.replace("matrix-", "");
  if (variant.startsWith("resume-") && variant !== "resume-live") {
    const h = await recoveryFixture(testIdentity({ connEpoch: 2 }));
    const pending = h.session.resume(
      { threadId: "thread", previousConnEpoch: 1, by: "owner" },
      effectContext(h.identity),
    );
    await h.waitWrites(3);
    for (const record of fixture.records) await h.receive(record.frame);
    const ok = (await pending).ok;
    assertFixture(
      {
        ok,
        events: h.events.map((event) => event.type),
        requests: h.book.snapshot().requests.length,
        terminal: h.events.filter((event) => event.type === "turn.completed").length,
      },
      fixture.expected[0],
    );
    expect(h.write.frames()[2]).toMatchObject({
      method: "thread/resume",
      params: { threadId: "thread", sandbox: "read-only", approvalsReviewer: "user" },
    });
    if (ok) expect(h.order).toContain("isolation-after:thread");
    expect(h.write.frames()).toHaveLength(3);
    return h.write.frames();
  }
  const h = await recoveryFixture();
  await activeRecovery(h, variant !== "interrupt-survivor" && variant !== "interrupt-kill");
  if (variant === "resume-live") {
    const saved = await h.session.checkpoint();
    const attached = await recoveryFixture(h.identity, h.store, false);
    const records = fixture.records.map((record) => ({
      line: JSON.stringify(record.frame),
      source: h.source(saved.journal.offset + record.ordinal),
    }));
    const ok = (
      await attached.session.restoreLive(saved, {
        identity: h.identity,
        hostAlive: true,
        initialized: true,
        through: saved.journal.offset + fixture.records.length,
        records,
      })
    ).ok;
    assertFixture(
      {
        ok,
        frames: attached.write.frames(),
        events: attached.events.map((event) => event.type),
        states: attached.book.snapshot().requests.map((entry) => entry.state),
      },
      fixture.expected[0],
    );
    return attached.write.frames();
  }
  if (variant === "interrupt-rpc" || variant === "interrupt-eof") {
    expect((await h.session.interrupt(effectContext(h.identity))).ok).toBe(true);
    for (const record of fixture.records) {
      if (record.frame !== undefined) await h.receive(record.frame);
      else {
        h.session.eof();
        await h.session.checkpoint();
      }
    }
    assertFixture(
      {
        terminal: h.events.filter((event) => event.type === "turn.completed").length,
        state: h.session.snapshot().state,
        clean: h.order.includes("thread/backgroundTerminals/clean"),
      },
      fixture.expected[0],
    );
    return h.write.frames();
  }
  const entry = h.book.snapshot().requests[0];
  if (variant === "interrupt-queued" && entry === undefined) throw new Error("request_fixture_missing");
  if (variant === "interrupt-queued" && entry !== undefined)
    expect(
      (await h.resolution.queue(entry.requestKey, 1, "accept", approvalContext(h.identity, entry.requestKey))).ok,
    ).toBe(true);
  if (variant === "interrupt-survivor" || variant === "interrupt-kill") h.control.commands = [77];
  const cancel = h.recovery.cancel(effectContext(h.identity), effectContext(h.identity));
  await h.waitWrites(5);
  if (variant === "interrupt-queued" && entry !== undefined)
    expect((await h.resolution.send(entry.requestKey, 2)).ok).toBe(false);
  for (const record of fixture.records) {
    const frame = record.frame;
    if (frame?.["id"] === "lifecycle:3") {
      await h.waitWrites(6);
      if (variant === "interrupt-survivor") {
        expect(h.control.commands).toEqual([77]);
        h.control.commands = [];
      }
    }
    await h.receive(frame);
  }
  const result = await cancel;
  assertFixture(
    {
      ok: result.ok,
      quiescent: result.ok && result.value.quiescent,
      kills: h.control.kills,
      states: h.book.snapshot().requests.map((request) => request.state),
      openItems: h.session.snapshot().openItems,
      outcomes: h.events.filter((event) => event.type === "item.completed").length,
    },
    fixture.expected[0],
  );
  expect(h.order).not.toContain("response");
  return h.write.frames();
}
