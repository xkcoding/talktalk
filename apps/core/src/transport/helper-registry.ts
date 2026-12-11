import { isTerminal } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { Store } from "../store/store.ts";
import type { JsonObject, RecordRow } from "../store/types.ts";

export const HELPER_KIND = "transport.helper";

export interface HelperRegistration {
  readonly laneId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly generation: number;
  readonly hostPid: number;
  readonly uid: number;
  readonly expiresAt: number;
  readonly verifier: string;
}

export function registerTransport(registry: Registry): void {
  registry.registerMigrations("transport", [{ version: 1, sql: recordTableSql("transport_helpers") }]);
  registry.registerRecordKind({ kind: HELPER_KIND, table: "transport_helpers" });
  registry.registerTransitionObserver("transport.revoke", (ctx, transition) => {
    if (transition.entity !== "task" || (transition.to !== null && !isTerminal("task", transition.to)))
      return undefined;
    const records = ctx.records(HELPER_KIND).filter((row) => row.fields["taskId"] === transition.id);
    return {
      records: records.map((row) => ({
        op: "delete",
        kind: HELPER_KIND,
        id: row.id,
        expectedVersion: row.version,
        decider: "rule:transport.terminal",
      })),
    };
  });
}

function decode(row: RecordRow | undefined): HelperRegistration | undefined {
  if (!row) return undefined;
  const f = row.fields;
  const taskId = f["taskId"],
    attemptId = f["attemptId"],
    generation = f["generation"];
  const hostPid = f["hostPid"],
    uid = f["uid"],
    expiresAt = f["expiresAt"],
    verifier = f["verifier"];
  if (
    typeof taskId !== "string" ||
    typeof attemptId !== "string" ||
    typeof generation !== "number" ||
    typeof hostPid !== "number" ||
    typeof uid !== "number" ||
    typeof expiresAt !== "number" ||
    typeof verifier !== "string"
  )
    return undefined;
  return { laneId: row.id, taskId, attemptId, generation, hostPid, uid, expiresAt, verifier };
}

export interface Helpers {
  read(laneId: string): Promise<HelperRegistration | undefined>;
  watch(callback: () => void): () => void;
}

/** No topic on verifier records: neither raw tokens nor verifiers enter projection streams. */
export class HelperRegistry implements Helpers {
  readonly #store: Store;
  readonly #listeners = new Set<() => void>();
  constructor(store: Store) {
    this.#store = store;
  }

  read(laneId: string): Promise<HelperRegistration | undefined> {
    return this.#store.transact("transport.lookup", "code:transport", (_scope, ctx) => ({
      value: decode(ctx.record(HELPER_KIND, laneId)),
    }));
  }

  watch(callback: () => void): () => void {
    this.#listeners.add(callback);
    const stop = this.#store.subscribe(["tasks"], callback);
    return () => {
      this.#listeners.delete(callback);
      stop();
    };
  }

  async put(registration: HelperRegistration): Promise<void> {
    const { laneId, ...data } = registration;
    const fields: JsonObject = data;
    const outcome = await this.#store.commit(
      {
        commandId: this.#store.ports.ids.id("cmd"),
        name: "transport.register",
        args: { laneId },
        actor: "code:transport",
      },
      (ctx) => {
        const current = ctx.record(HELPER_KIND, laneId);
        return {
          result: null,
          records: [
            current
              ? {
                  op: "update",
                  kind: HELPER_KIND,
                  id: laneId,
                  expectedVersion: current.version,
                  fields,
                  decider: "code:transport",
                }
              : { op: "insert", kind: HELPER_KIND, id: laneId, fields, decider: "code:transport" },
          ],
        };
      },
    );
    if (!outcome.ok) throw new Error("helper_registration_failed");
    for (const listener of this.#listeners) listener();
  }

  async revoke(laneId: string): Promise<void> {
    const outcome = await this.#store.commit(
      {
        commandId: this.#store.ports.ids.id("cmd"),
        name: "transport.revoke",
        args: { laneId },
        actor: "code:transport",
      },
      (ctx) => {
        const row = ctx.record(HELPER_KIND, laneId);
        return {
          result: null,
          records: row
            ? [{ op: "delete", kind: HELPER_KIND, id: laneId, expectedVersion: row.version, decider: "code:transport" }]
            : [],
        };
      },
    );
    if (!outcome.ok) throw new Error("helper_revocation_failed");
    for (const listener of this.#listeners) listener();
  }
}
