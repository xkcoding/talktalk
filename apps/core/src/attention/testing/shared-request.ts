import { expect } from "bun:test";

import type { Change } from "../../store/types.ts";
import { observedFixture, originFields } from "./observed.ts";

export const orders = ["task-first", "approval-first", "same-commit"] as const;
export async function sharedRequest(order: (typeof orders)[number]) {
  const fixture = observedFixture(),
    store = fixture.open();
  const taskId = store.ports.ids.id("task"),
    approvalId = store.ports.ids.id("approval");
  const fields = { ...originFields(store), taskId };
  const changes: Change[] = [
    { op: "insert", entity: "task", id: taskId, state: "waiting_approval", fields, decider: "code:test" },
    { op: "insert", entity: "approval", id: approvalId, state: "pending", fields, decider: "code:test" },
  ];
  const batches =
    order === "same-commit" ? [changes] : (order === "task-first" ? changes : changes.toReversed()).map((c) => [c]);
  let firstId: string | undefined;
  for (const batch of batches) {
    expect(
      await store.commit(
        { commandId: store.ports.ids.id("cmd"), name: "test.pair", actor: "code:test", args: {} },
        () => ({ result: null, changes: batch }),
      ),
    ).toMatchObject({ ok: true });
    firstId ??= store.snapshot(["attention"]).records[0]?.id;
  }
  return { ...fixture, store, taskId, approvalId, fields, firstId };
}
