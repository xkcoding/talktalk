import type { EntityId } from "@talktalk/protocol";

import type { Registry, Transition } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { ReadContext, RecordOp } from "../store/types.ts";

const KIND = "notification_episode.sequence";
export function registerEpisodes(registry: Registry): void {
  registry.registerMigrations("notification_episode", [{ version: 1, sql: recordTableSql("notification_episodes") }]);
  registry.registerRecordKind({ kind: KIND, table: "notification_episodes" });
}
export function episode(ctx: ReadContext, entity: EntityId, id: string): number {
  return ctx.record(KIND, `${entity}:${id}`)?.version ?? 0;
}
/** A durable per-origin sequence survives deletion/re-insertion and equal wall-clock timestamps. */
export function observeEpisode(ctx: ReadContext, t: Transition): { seq: number; writes: readonly RecordOp[] } {
  const id = `${t.entity}:${t.id}`,
    row = ctx.record(KIND, id);
  if (row && t.from === t.to) return { seq: row.version, writes: [] };
  const op: RecordOp = row
    ? { op: "update", kind: KIND, id, expectedVersion: row.version, fields: {}, decider: "rule:notification.episode" }
    : { op: "insert", kind: KIND, id, decider: "rule:notification.episode" };
  return { seq: (row?.version ?? 0) + 1, writes: [op] };
}
