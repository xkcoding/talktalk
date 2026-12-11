import { CoreFrame, SubscriptionStore, type Row } from "@talktalk/protocol";

import { commitWrites, fakeStore, fixtureRegistry } from "../../store/testing/fixture.ts";
import type { Writes } from "../../store/types.ts";
import { registerTransport } from "../helper-registry.ts";
import { projection, SnapshotStream, type Projection, type SnapshotSink } from "../snapshot.ts";

export function transportStore(seed = 1, file?: string) {
  const registered = fixtureRegistry();
  registerTransport(registered.registry);
  const fixture = fakeStore(seed, { fixture: registered, ...(file ? { path: file } : {}) });
  const { store, ports } = fixture;
  const repoId = ports.ids.id("repo"),
    instanceId = ports.ids.id("agent"),
    attemptId = ports.ids.id("attempt");
  const insert = (id = ports.ids.id("task"), title = "fixture"): Writes => ({
    changes: [
      {
        op: "insert",
        entity: "task",
        id,
        state: "queued",
        decider: "rule:fixture",
        fields: {
          kind: "change",
          repoId,
          instanceId,
          attemptId,
          generation: 1,
          title,
          fixRounds: { used: 0, max: 2 },
          coverageGaps: [],
          reviewItemsOpen: 0,
        },
      },
    ],
  });
  const projected = projection({
    row: () => {
      throw new Error("unregistered_record_projection");
    },
    deleted: () => {
      throw new Error("unregistered_record_projection");
    },
  });
  const received: CoreFrame[] = [];
  const client = new SubscriptionStore();
  let writable = true;
  const sink: SnapshotSink = {
    offer(frame) {
      if (!writable) return false;
      received.push(frame);
      if (frame.type === "snapshot") client.applySnapshot(frame);
      if (frame.type === "changed") client.applyChanged(frame);
      return true;
    },
    fail: (frame) => {
      received.push(frame);
    },
  };
  const stream = (p: Projection = projected) =>
    new SnapshotStream({
      store,
      projection: p,
      subscriptionId: ports.ids.id("sub"),
      topics: ["tasks"],
      sink,
      safe: () => true,
    });
  const expected = (): readonly Row[] => projected.rows(store.snapshot(["tasks"]));
  return {
    ...fixture,
    insert,
    projected,
    received,
    client,
    sink,
    stream,
    expected,
    writable: (next: boolean) => {
      writable = next;
    },
    commit: (writes: Writes) => commitWrites(store, writes),
  };
}
