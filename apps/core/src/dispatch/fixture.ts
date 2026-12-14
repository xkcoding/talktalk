import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";

import { registerAuthz } from "../authz/register.ts";
import { saveTemplateWrites } from "../authz/templates/store.ts";
import { capabilities, template, tid } from "../authz/testing/builders.ts";
import { fakePorts } from "../kernel/fakes.ts";
import { Registry } from "../store/registry.ts";
import { entityTableSql } from "../store/schema.ts";
import type { StoreHooks } from "../store/sql.ts";
import { Store } from "../store/store.ts";
import { tempDb } from "../store/testing/fixture.ts";
import { createTask } from "./dispatch-txn.ts";
import { registerRows } from "./rows.ts";

export const request = { repoId: tid("repo", 1), instanceId: tid("agent", 1), changeId: "example" };
const base = { targetBranch: "main", baseSha: "a".repeat(40), validateDigest: "sha256:" + "b".repeat(64) };
export async function fixture(hooks: StoreHooks = {}, setup?: (registry: Registry) => void, policy = template()) {
  const ports = fakePorts(345);
  const registry = testRegistry();
  setup?.(registry);
  const path = tempDb();
  const store = Store.open({ path, registry, ports, hooks });
  const command = (name: string, actor = "owner") => ({ commandId: ports.ids.id("cmd"), name, actor, args: {} });
  const seed = await store.commit(command("seed"), (ctx) => {
    const saved = saveTemplateWrites(ctx, policy, {
      confirmation: {
        tier: 3,
        confirmationId: "fixture",
        credentialIds: policy.scope.secrets.map((b) => b.credentialId),
      },
      actor: "owner",
      at: ctx.at,
      newId: () => ctx.newId("template"),
    });
    if (!saved.ok) throw new Error(saved.error.message);
    return {
      ...saved.writes,
      result: {},
      changes: [
        ...policy.scope.secrets.map(
          (b) =>
            ({ op: "insert", entity: "credential", id: b.credentialId, state: "valid", decider: "fixture" }) as const,
        ),
        { op: "insert", entity: "agent", state: "ready", id: request.instanceId, decider: "fixture" },
      ],
    };
  });
  if (!seed.ok) throw new Error(seed.error.message);
  const start = (repo = "/fixture/repo", sha = base.baseSha, changeId = request.changeId) =>
    store.commit(
      command("task.dispatch"),
      createTask({ ...request, changeId }, { ...base, baseSha: sha }, { repo, capabilities: capabilities() }),
    );
  return { store, path, ports, command, start, registry };
}
export function testRegistry() {
  const registry = new Registry();
  registerRows(registry);
  registerAuthz(registry);
  for (const entity of ["agent", "credential"] as const) {
    registry.registerMigrations(entity, [{ version: 1, sql: entityTableSql("fixture_" + entity) }]);
    registry.registerEntity({ entity, table: "fixture_" + entity, topic: entity + "s" });
  }
  return registry;
}

// The isolation root lives for a whole test process, including all ten gate repeats.
// Each campaign database has a private directory allocated by tempDb().
export function releaseCampaignStore(store: Store) {
  store.close();
  const dir = dirname(store.path);
  if (
    resolve(dirname(dir)) !== resolve(tmpdir()) ||
    !/^store-[a-zA-Z0-9]{6}$/.test(basename(dir)) ||
    basename(store.path) !== "core.db"
  )
    throw new Error("Unexpected campaign database path");
  rmSync(dir, { recursive: true, force: true });
}
