// Integration on a real SQLite file (spec "Mandate created with its subject"; INV-AUTHZ-003).
import { describe, expect, test } from "bun:test";

import { FX, effect, enqueue, query } from "../../store/testing/fixture.ts";
import { OutboxWorker } from "../../store/worker.ts";
import { MANDATE_VERSION_PRECONDITION } from "../register.ts";
import { mandate, tid } from "../testing/builders.ts";
import { authzStore, commitAs, storedMandate } from "../testing/store.ts";
import { mandateCreation } from "./persist.ts";

const TASK = tid("task", 1);
const MANDATE = tid("mandate", 1);

function dispatch(store: ReturnType<typeof authzStore>["store"]) {
  const created = mandateCreation(mandate());
  return commitAs(store, "owner", "task.dispatch", () => ({
    changes: [{ op: "insert", entity: "task", id: TASK, state: "queued", fields: created.fields, decider: "owner" }],
    audit: [created.audit],
  }));
}

function faultyStore() {
  const control: { failAt?: number; seen: number } = { seen: 0 };
  const opened = authzStore({
    hooks: {
      afterStatement: (index) => {
        control.seen = Math.max(control.seen, index);
        if (index === control.failAt) throw new Error(`fault after statement ${index}`);
      },
    },
  });
  return { ...opened, control };
}

const precondition = (expected: number) => ({ kind: MANDATE_VERSION_PRECONDITION, ref: TASK, expected });

async function sendOne(withMandate: boolean) {
  const opened = authzStore();
  if (withMandate) await dispatch(opened.store);
  const id = await enqueue(opened.store, effect(FX.once, "turn", { preconditions: [precondition(1)] }));
  const worker = new OutboxWorker(opened.store, { id: "w1" });
  await worker.drain();
  await worker.idle();
  return { ...opened, id };
}

const rows = (path: string) => ({
  tasks: query(path, "SELECT id FROM fixture_tasks WHERE id = ?", TASK).length,
  mandates: query(path, "SELECT seq FROM audit WHERE entity = 'mandate' AND entity_id = ?", MANDATE).length,
});

describe("same transaction integration on a real SQLite file", () => {
  describe("INV-AUTHZ-003 task and mandate in the same transaction", () => {
    test("INV-AUTHZ-003: same transaction: dispatch writes the task with mandate v1, grantedBy and template@version", async () => {
      const { store, path } = authzStore();
      expect(await dispatch(store)).toMatchObject({ ok: true });
      expect(storedMandate(store, TASK)).toMatchObject({
        version: 1,
        grantedBy: { kind: "owner_action", ref: tid("cmd", 1) },
        template: { id: tid("template", 1), version: 1 },
      });
      expect(rows(path)).toEqual({ tasks: 1, mandates: 1 });
    });

    test("INV-AUTHZ-003: same transaction: a fault after any statement leaves neither the task nor its mandate", async () => {
      const probe = faultyStore();
      await dispatch(probe.store);
      const statements = probe.control.seen;
      // receipt, task insert (with the mandate field), task audit row, mandate creation audit row
      expect(statements).toBe(4);
      for (let failAt = 1; failAt <= statements; failAt += 1) {
        const { store, path, control } = faultyStore();
        control.failAt = failAt;
        expect(await dispatch(store)).toMatchObject({ ok: false });
        expect({ failAt, ...rows(path) }).toEqual({ failAt, tasks: 0, mandates: 0 });
      }
    });
  });

  describe("INV-AUTHZ-003 no effect for a subject without a mandate", () => {
    test("INV-AUTHZ-003: an effect for a task without a mandate is refused, nothing is sent, and the refusal is audited", async () => {
      const { store, path, log, id } = await sendOne(false);
      expect(log).toEqual([]);
      expect(store.outbox.row(id)).toMatchObject({ status: "superseded", reason: "precondition_failed" });
      const [audit] = query(
        path,
        "SELECT decider, refs FROM audit WHERE entity_id = ? AND to_state = 'superseded'",
        id,
      );
      expect(JSON.parse(String(audit?.["refs"]))).toMatchObject({
        kind: MANDATE_VERSION_PRECONDITION,
        detail: "no_mandate",
      });
    });

    test("the same effect for a task whose mandate is at the expected version is sent", async () => {
      const { log } = await sendOne(true);
      expect(log.map((run) => run.type)).toEqual([FX.once]);
    });
  });
});
