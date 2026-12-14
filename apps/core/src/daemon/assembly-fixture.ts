import { Row } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { entityTableSql, recordTableSql } from "../store/schema.ts";
import { commitWrites } from "../store/testing/fixture.ts";
import type { PresenceSink } from "../transport/presence.ts";
import type { BuildModules } from "./module.ts";
import { serve } from "./serve.ts";

export const assemblyEntry = import.meta.path;

const build: BuildModules = (ports) => {
  const ids = fakePorts(81).ids;
  const id = ids.id("task"),
    kind = "fixture.item",
    decider = "rule:fixture";
  const fields = {
    kind: "change",
    repoId: ids.id("repo"),
    instanceId: ids.id("agent"),
    attemptId: ids.id("attempt"),
    generation: 1,
    fixRounds: { used: 0, max: 2 },
    coverageGaps: [],
    reviewItemsOpen: 0,
  };
  const presence: PresenceSink = {
    present(connectionId, frame) {
      process.send?.({ type: "present", connectionId, frame });
    },
    disconnected(connectionId) {
      process.send?.({ type: "disconnected", connectionId });
    },
  };
  let registered = false,
    reads = 0;
  return {
    modules: [
      {
        name: "fixture",
        declare(registry) {
          registry.registerMigrations("fixture", [
            { version: 1, sql: recordTableSql("fixture_items") },
            { version: 2, sql: entityTableSql("fixture_tasks") },
          ]);
          registry.registerRecordKind({ kind, table: "fixture_items", topic: "tasks" });
          registry.registerEntity({ entity: "task", table: "fixture_tasks", topic: "tasks" });
        },
        start({ registry, store }) {
          registry.registerRecoveryHook("seed", 1, async () => {
            const outcome = await commitWrites(store, {
              records: [{ op: "insert", kind, id, decider, fields: { title: "projected" } }],
              changes: [
                {
                  op: "insert",
                  entity: "task",
                  id: ids.id("task"),
                  state: "queued",
                  decider,
                  fields: { ...fields, title: "native" },
                },
              ],
            });
            if (!outcome.ok) throw new Error("seed failed");
          });
        },
        register({ commands }) {
          commands.register("task.retry", () => ({
            result: { attemptId: ports.ids.id("attempt"), generation: 2 },
            records: [{ op: "update", kind, id, expectedVersion: 1, fields: { title: "updated" }, decider }],
          }));
          registered = true;
        },
      },
    ],
    ownerSurface() {
      if (!registered || ++reads !== 1) throw new Error("surface order");
      return {
        ...(process.argv[3] === "sink" ? { presence } : {}),
        records: {
          row(record) {
            if (record.kind !== kind) return [];
            const row = Row.decode({
              ...fields,
              entity: "task",
              id: record.id,
              version: record.version,
              asOf: record.asOf,
              since: record.asOf,
              state: "queued",
              title: record.fields["title"],
            });
            if (!row.ok) throw new Error("projection failed");
            return [row.value];
          },
          deleted: () => [],
        },
      };
    },
  };
};

const overwrite: BuildModules = (ports) => {
  ports.random.bytes = (count) => new Uint8Array(count);
  return { modules: [] };
};

if (import.meta.main) {
  const root = process.argv[2];
  if (!root) throw new Error("missing root");
  if (process.argv[3] === "overwrite") {
    process.exit(await serve(root, overwrite, "0.1.0", root));
  }
  const exit = await serve(root, build, "0.1.0", root, fakePorts(42));
  if (exit) process.exit(exit);
}
