import { describe, expect, test } from "bun:test";

import type { Store } from "../../store/store.ts";
import { mandate, tid } from "../testing/builders.ts";
import { authzStore, commitAs, storedMandate } from "../testing/store.ts";
import { mandateCreation } from "./persist.ts";
import { editMandate, type MandateEdit } from "./widen.ts";

const TASK = tid("task", 1);

async function withMandate(): Promise<Store> {
  const { store } = authzStore();
  const created = mandateCreation(mandate());
  const outcome = await commitAs(store, "owner", "task.dispatch", () => ({
    changes: [{ op: "insert", entity: "task", id: TASK, state: "queued", fields: created.fields, decider: "owner" }],
    audit: [created.audit],
  }));
  if (!outcome.ok) throw new Error(outcome.error.message);
  return store;
}

const edit = (store: Store, actor: string, change: MandateEdit, expectedVersion = 1) =>
  commitAs(store, actor, "mandate.edit", (ctx) => {
    const result = editMandate(ctx, {
      taskId: TASK,
      expectedVersion,
      actor: ctx.command.actor,
      ref: "cmd:x",
      edit: change,
    });
    return { ...result.writes, result: result.ok ? { version: result.mandate.version } : { error: result.error.code } };
  });

const addPath: MandateEdit = { op: "add_write_path", path: "/etc/hosts" };

describe("INV-AUTHZ-003 only the owner widens a mandate", () => {
  test.each(["agent", "bot:writer", "code:tt", "code:authz.widen", "model:gpt"])(
    "INV-AUTHZ-003: actor %s adding a write path is rejected, the version is unchanged and the refusal is audited",
    async (actor) => {
      const store = await withMandate();
      const outcome = await edit(store, actor, addPath);
      expect(outcome).toMatchObject({ ok: true, value: { error: "not_owner" } });
      const after = storedMandate(store, TASK);
      expect(after?.version).toBe(1);
      expect(after?.scope.writePaths).not.toContain("/etc/hosts");
      const refusal = store.auditTrail("mandate", tid("mandate", 1)).find((row) => row.reason === "refused:not_owner");
      expect(refusal).toMatchObject({ actor, decider: "rule:authz.mandate.owner-only", refs: { actor } });
    },
  );

  test("INV-AUTHZ-003: an owner edit bumps the version exactly once and the audit row names the owner", async () => {
    const store = await withMandate();
    expect(await edit(store, "owner", addPath)).toMatchObject({ ok: true, value: { version: 2 } });
    expect(storedMandate(store, TASK)).toMatchObject({
      version: 2,
      scope: { writePaths: expect.arrayContaining(["/etc/hosts"]) },
    });
    const audit = store.auditTrail("mandate", tid("mandate", 1)).find((row) => row.to === "v2");
    expect(audit).toMatchObject({ actor: "owner", decider: "owner", from: "v1", refs: { ref: "cmd:x" } });
  });

  test("INV-AUTHZ-003: an owner edit against a stale version is refused without a change (CAS)", async () => {
    const store = await withMandate();
    await edit(store, "owner", addPath);
    const outcome = await edit(store, "owner", { op: "add_network_host", host: "api.example.com" }, 1);
    expect(outcome).toMatchObject({ ok: true, value: { error: "stale_mandate" } });
    expect(storedMandate(store, TASK)?.version).toBe(2);
  });

  test("INV-AUTHZ-003: a change for a task without a mandate is refused and audited", async () => {
    const { store } = authzStore();
    const outcome = await edit(store, "owner", addPath);
    expect(outcome).toMatchObject({ ok: true, value: { error: "no_mandate" } });
    expect(store.auditTrail("mandate", TASK).map((row) => row.reason)).toEqual(["refused:no_mandate"]);
  });

  test("confirming an inferred mandate is an owner edit that sets intent explicit", async () => {
    const store = await withMandate();
    expect(await edit(store, "owner", { op: "confirm_intent" })).toMatchObject({ ok: true, value: { version: 2 } });
    expect(storedMandate(store, TASK)?.intent).toBe("explicit");
  });
});
