import { expect } from "bun:test";

import { effectContext } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { Fixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import { activeRecovery, recoveryFixture } from "./recovery-fixture.test.ts";
import { assertFixture } from "./replay-assert.test.ts";

export const lifecycleVariants = [
  "lifecycle-success",
  "lifecycle-failed",
  "lifecycle-interrupted",
  "lifecycle-open-item",
  "lifecycle-delta",
  "lifecycle-duplicate",
  "lifecycle-busy",
] as const;
export async function replayLifecycle(fixture: Fixture): Promise<readonly unknown[]> {
  const h = await recoveryFixture();
  await activeRecovery(h);
  const before = h.events.length;
  let busy = false;
  for (const record of fixture.records) {
    if (record.frame !== undefined) await h.receive(record.frame, h.source(100 + record.ordinal));
    else if (record.control?.kind === "redeliver") {
      const ordinal = record.control.of;
      const original = fixture.records.find((row) => row.ordinal === ordinal);
      if (original === undefined) throw new Error("redelivery_fixture_missing");
      await h.receive(original.frame, h.source(100 + original.ordinal));
    } else if (record.control?.kind === "delay") {
      const writes = h.write.frames().length;
      busy = !(await h.session.send({ text: "unauthorized mid-turn" }, effectContext(h.identity))).ok;
      expect(h.write.frames()).toHaveLength(writes);
    }
  }
  const snapshot = h.session.snapshot();
  const observed = h.events
    .slice(before)
    .map(({ origin: _origin, observedAt: _at, source: _source, vendor: _vendor, ...body }) => body);
  assertFixture({ state: snapshot.state, openItems: snapshot.openItems, busy, events: observed }, fixture.expected[0]);
  return h.write.frames();
}
