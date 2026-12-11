import { ATTENTION_KINDS, ATTENTION_STATES, ENTITY_IDS, fields, s } from "@talktalk/protocol";

import { isRecord, parseJson } from "../store/record.ts";
import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { JsonObject, RecordRow } from "../store/types.ts";
import type { Item } from "./item.ts";

export const ITEM_KIND = "attention.item";
const itemSchema = s.object({
  id: s.id("attention"),
  kind: s.enum(ATTENTION_KINDS),
  state: s.enum(ATTENTION_STATES),
  origin: s.oneOf([
    s.object({
      taskId: s.id("task"),
      attemptId: s.id("attempt"),
      generation: fields.generation,
      requestKey: s.optional(fields.requestKey),
    }),
    s.object({ jobId: s.string({ max: 4000 }), runId: s.string({ max: 4000 }) }),
    s.object({ credentialId: s.id("cred") }),
    s.object({ entity: s.enum(ENTITY_IDS), id: s.string({ max: 4000 }) }),
  ]),
  subject: s.object({ entity: s.enum(ENTITY_IDS), id: s.string({ max: 4000 }) }),
  displayState: s.string({ max: 4000 }),
  dedupeKey: s.string({ max: 4000 }),
  options: fields.options,
  answerable: s.boolean(),
  freeText: s.boolean(),
  context: s.object({
    agent: s.string({ max: 4000 }),
    lane: s.string({ max: 4000 }),
    changeId: s.string({ max: 4000 }),
    text: s.string({ max: 4000 }),
  }),
  since: s.timestamp(),
  previousItemId: s.optional(s.id("attention")),
  reason: s.optional(s.string({ max: 4000 })),
  decider: s.string({ max: 4000 }),
});

export function registerItems(registry: Registry): void {
  registry.registerMigrations("attention", [
    {
      version: 1,
      sql:
        recordTableSql("attention_items") +
        `
    CREATE UNIQUE INDEX attention_one_open ON attention_items (json_extract(fields, '$.item.dedupeKey'))
      WHERE json_extract(fields, '$.item.state') = 'open';
  `,
    },
  ]);
  registry.registerRecordKind({ kind: ITEM_KIND, table: "attention_items", topic: "attention" });
}

/** Round-trip the module's typed values to the store's deliberately JSON-only write contract. */
export function jsonFields(value: object): JsonObject {
  const json = parseJson(JSON.stringify(value));
  if (!isRecord(json)) throw new TypeError("attention fields must be an object");
  return json;
}

export function readItem(row: RecordRow): Item {
  const result = itemSchema.decode(row.fields["item"]);
  if (!result.ok || result.value.id !== row.id) throw new TypeError("invalid stored attention item");
  return result.value;
}
