import { fakePorts } from "../../kernel/fakes.ts";
import { Registry } from "../../store/registry.ts";
import { entityTableSql } from "../../store/schema.ts";
import type { StoreHooks } from "../../store/sql.ts";
import { Store } from "../../store/store.ts";
import { tempDb } from "../../store/testing/fixture.ts";
import { createItem } from "../item.ts";
import { registerItems } from "../records.ts";

export function attentionFixture(hooks: StoreHooks = {}) {
  const registry = new Registry();
  registerItems(registry);
  const entities = ["task", "approval", "question", "job", "source", "credential", "bot"] as const;
  registry.registerMigrations("origin", [
    { version: 1, sql: entities.map((entity) => entityTableSql(`origin_${entity}`)).join("\n") },
  ]);
  for (const entity of entities) registry.registerEntity({ entity, table: `origin_${entity}`, topic: `${entity}s` });
  const ports = fakePorts(17);
  const path = tempDb();
  return { registry, ports, path, open: () => Store.open({ path, registry, ports, hooks }) };
}

export function questionFixture(ports: ReturnType<typeof fakePorts>) {
  return createItem({
    id: ports.ids.id("attention"),
    kind: "question",
    choices: [{ id: "yes", label: "继续" }],
    origin: { taskId: ports.ids.id("task"), attemptId: ports.ids.id("attempt"), generation: 1 },
    subject: { entity: "question", id: ports.ids.id("question") },
    context: { agent: "Codex", lane: "lane-a", changeId: "attention-notifications", text: "Continue?" },
    since: ports.clock.now(),
    dedupeKey: "fixture-question",
  });
}
