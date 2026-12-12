import { isPlainObject } from "@talktalk/protocol";

import { Registry } from "../../store/registry.ts";
import { recordTableSql } from "../../store/schema.ts";
import type { Store } from "../../store/store.ts";
import type { JsonObject, RecordOp } from "../../store/types.ts";
import type { SessionIdentity } from "../contract.ts";
import type { RequestSnapshot, RequestStore } from "./request-state.ts";
import { sameSession } from "./request-state.ts";

const SNAPSHOT = "codex_contract.snapshot";
export const CONTRACT_RECORD = "codex_contract.evidence";
export function registerContractStore(registry: Registry): void {
  registry.registerMigrations("codex_contract", [
    { version: 1, sql: recordTableSql("codex_contract_snapshots") + recordTableSql("codex_contract_evidence") },
  ]);
  registry.registerRecordKind({ kind: SNAPSHOT, table: "codex_contract_snapshots", topic: "codex_contract" });
  registry.registerRecordKind({ kind: CONTRACT_RECORD, table: "codex_contract_evidence", topic: "codex_contract" });
}
const key = (identity: SessionIdentity) =>
  JSON.stringify([
    identity.laneId,
    identity.connEpoch,
    identity.taskId,
    identity.attemptId,
    identity.generation,
    identity.instanceId,
  ]);
const snapshotShape = (value: unknown): value is RequestSnapshot =>
  isPlainObject(value) &&
  isPlainObject(value["identity"]) &&
  Number.isSafeInteger(value["revision"]) &&
  Number.isSafeInteger(value["journalOffset"]) &&
  Array.isArray(value["requests"]) &&
  Array.isArray(value["items"]);

/** Snapshot, cursor and event batch share C4's transaction and version CAS. No raw SQL writes. */
export function contractRequestStore(store: Store): RequestStore {
  return {
    async load(identity) {
      const row = store.snapshot(["codex_contract"]).records.find((r) => r.kind === SNAPSHOT && r.id === key(identity));
      if (!row) return undefined;
      const raw = row.fields["snapshot"];
      const value: unknown = typeof raw === "string" ? JSON.parse(raw) : undefined;
      if (!snapshotShape(value) || !sameSession(value.identity, identity)) throw new Error("contract_snapshot_invalid");
      return value; // CodexRequests also validates every request/item before using this image.
    },
    async commit(expectedRevision, next, events) {
      const id = key(next.identity);
      const outcome = await store.commit(
        {
          commandId: store.ports.ids.id("cmd"),
          name: "codex_contract.project",
          actor: "module:codex_contract",
          args: { revision: next.revision },
        },
        (ctx) => {
          const row = ctx.record(SNAPSHOT, id);
          if ((row?.version ?? 0) !== expectedRevision || next.revision !== expectedRevision + 1)
            return { result: false };
          const fields = { snapshot: JSON.stringify(next) };
          const update: RecordOp = row
            ? {
                op: "update",
                kind: SNAPSHOT,
                id,
                expectedVersion: row.version,
                fields,
                decider: "code:codex_contract.project",
              }
            : { op: "insert", kind: SNAPSHOT, id, fields, decider: "code:codex_contract.project" };
          return {
            result: true,
            records: [
              update,
              {
                op: "insert",
                kind: CONTRACT_RECORD,
                id: `${id}:${next.revision}`,
                fields: { events: JSON.stringify(events), journalOffset: next.journalOffset },
                decider: "code:codex_contract.project",
              },
            ],
          };
        },
      );
      return outcome.ok && outcome.value;
    },
  };
}
/** Create-only evidence: used for intent before bytes and a positive receipt after the C7 write. */
export async function saveContractEvidence(store: Store, id: string, fields: JsonObject): Promise<boolean> {
  const outcome = await store.commit(
    {
      commandId: store.ports.ids.id("cmd"),
      name: "codex_contract.evidence",
      actor: "module:codex_contract",
      args: { id },
    },
    (ctx) =>
      ctx.record(CONTRACT_RECORD, id)
        ? { result: false }
        : {
            result: true,
            records: [{ op: "insert", kind: CONTRACT_RECORD, id, fields, decider: "code:codex_contract.evidence" }],
          },
  );
  return outcome.ok && outcome.value;
}
