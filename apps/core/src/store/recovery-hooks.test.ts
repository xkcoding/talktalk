// Recovery applies the class rule row by row: each row's unknown hook sees the writes of the rows
// before it, and its writes pass the same validation and persist filters as any command. A hook
// whose writes are refused cannot fail recovery: its row still becomes unknown, without the hook.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import type { EffectId } from "@talktalk/protocol";

import { runRecovery } from "./recovery.ts";
import type { OutboxHook } from "./registry.ts";
import { Store } from "./store.ts";
import {
  commitWrites,
  createTask,
  effect,
  enqueue,
  fakeStore,
  fixtureRegistry,
  type Fixture,
} from "./testing/fixture.ts";

const SECRET = "canary-value-for-recovery-hooks";

function withHook(hook: OutboxHook): Fixture {
  const fixture = fixtureRegistry();
  fixture.registry.registerPersistFilter((value) => value.includes(SECRET));
  fixture.registry.registerEffect({ type: "fx.hooked", class: "once", deadlineMs: 1_000, onUnknown: hook });
  return fixture;
}

async function crashWithInFlight(
  fixture: Fixture,
  rows: number,
): Promise<{ path: string; ids: EffectId[]; ports: ReturnType<typeof fakeStore>["ports"] }> {
  const { store, path, ports } = fakeStore(1, { fixture });
  await commitWrites(store, createTask("task_a"));
  const ids: EffectId[] = [];
  for (let i = 0; i < rows; i += 1) {
    const id = await enqueue(store, effect("fx.hooked", `turn-${i}`));
    await store.outbox.markInFlight(id, (await store.outbox.claim(id, "dead", 60_000)) ?? 0, "dead");
    ids.push(id);
  }
  store.close();
  return { path, ids, ports };
}

test("INV-OUTBOX-002: two crashed once rows whose unknown hooks update the same task both recover", async () => {
  const fixture = withHook((ctx, row) => {
    const task = ctx.get("task", "task_a");
    const seen = Number(task?.fields["unknowns"] ?? 0);
    return {
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: task?.version ?? 0,
          fields: { unknowns: seen + 1, last: row.id },
          decider: "rule:test.unknown",
        },
      ],
    };
  });
  const { path, ids, ports } = await crashWithInFlight(fixture, 2);
  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(ids.map((id) => restarted.outbox.row(id)?.status)).toEqual(["unknown", "unknown"]);
  expect(restarted.snapshot(["tasks"]).rows[0]).toMatchObject({ version: 3, fields: { unknowns: 2 } });
});

test("a recovery hook writing a secret cannot persist it or fail recovery; its row still becomes unknown", async () => {
  const fixture = withHook((ctx) => {
    const version = ctx.get("task", "task_a")?.version ?? 0;
    return {
      changes: [
        {
          op: "update",
          entity: "task",
          id: "task_a",
          expectedVersion: version,
          fields: { token: SECRET },
          decider: "rule:test.unknown",
        },
      ],
    };
  });
  const { path, ids, ports } = await crashWithInFlight(fixture, 1);
  const restarted = Store.open({ path, registry: fixture.registry, ports });
  await runRecovery(restarted);
  expect(restarted.outbox.row(ids[0] ?? "")?.status).toBe("unknown");
  restarted.close();
  expect(readFileSync(path, "latin1").includes(SECRET)).toBe(false);
});
