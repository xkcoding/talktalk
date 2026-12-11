// Reads on the store's separate read connection: the snapshot of topics (one read transaction,
// with the highest committed audit seq) and an entity's audit trail.
import type { Database } from "bun:sqlite";

import type { Timestamp } from "@talktalk/protocol";

import { parseJsonObject, Rec } from "./record.ts";
import { listRecords } from "./records.ts";
import type { Registry } from "./registry.ts";
import { decodeState, listUnattended } from "./rows.ts";
import { OUTBOX_TOPIC, type AuditRow, type Snapshot } from "./types.ts";

/** Rows and records of `topics` and the highest audit sequence they reflect, from one read transaction. */
export function readSnapshot(
  reader: Database,
  registry: Registry,
  topics: readonly string[],
  asOf: Timestamp,
): Snapshot {
  const read = {
    all: (sql: string, ...params: (string | number)[]) =>
      reader
        .query(sql)
        .all(...params)
        .map((row) => new Rec(row)),
  };
  reader.run("BEGIN");
  try {
    const seq = new Rec(reader.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM audit").get()).num("seq");
    const rows = topics.flatMap((topic) =>
      registry
        .entitiesForTopic(topic)
        .flatMap((descriptor) =>
          read.all(`SELECT * FROM ${descriptor.table} ORDER BY id`).map((row) => decodeState(descriptor.entity, row)),
        ),
    );
    const records = topics.flatMap((topic) =>
      registry.recordKindsForTopic(topic).flatMap(({ kind }) => listRecords(read, registry, kind)),
    );
    const unattended = topics.includes(OUTBOX_TOPIC) ? listUnattended(read) : [];
    return { asOf, seq, rows, records, unattended };
  } finally {
    reader.run("COMMIT");
  }
}

/** The audit trail of one entity row, oldest first. */
export function readAuditTrail(reader: Database, entity: string, id: string): AuditRow[] {
  return reader
    .query("SELECT * FROM audit WHERE entity = ? AND entity_id = ? ORDER BY seq")
    .all(entity, id)
    .map((row) => {
      const rec = new Rec(row);
      return {
        seq: rec.num("seq"),
        at: rec.str("at"),
        commandId: rec.strOrNull("command_id"),
        actor: rec.str("actor"),
        entity: rec.str("entity"),
        id: rec.str("entity_id"),
        from: rec.strOrNull("from_state"),
        to: rec.strOrNull("to_state"),
        reason: rec.strOrNull("reason"),
        decider: rec.str("decider"),
        refs: parseJsonObject(rec.str("refs")),
      };
    });
}
