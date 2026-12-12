// A real store (SQLite file) with the store's fixture `task` entity, for authz integration tests.
import type { TaskId } from "@talktalk/protocol";

import type { StoreHooks } from "../../store/sql.ts";
import type { Store } from "../../store/store.ts";
import { fakeStore, fixtureRegistry } from "../../store/testing/fixture.ts";
import type { CommitOutcome, HandlerContext, JsonValue, StateRow, Writes } from "../../store/types.ts";
import type { Mandate } from "../mandate/model.ts";
import { mandateOf } from "../mandate/persist.ts";
import { registerAuthz } from "../register.ts";

/** `path` reopens an existing store file (a restart). */
export function authzStore(options: { readonly hooks?: StoreHooks; readonly path?: string } = {}) {
  const fixture = fixtureRegistry();
  registerAuthz(fixture.registry);
  return fakeStore(7, { fixture, ...options });
}

/** Commit `handler`'s writes as `actor`; the result is whatever the handler returns as `result`. */
export function commitAs(
  store: Store,
  actor: string,
  name: string,
  handler: (ctx: HandlerContext) => Writes & { readonly result?: JsonValue },
): Promise<CommitOutcome<JsonValue>> {
  return store.commit(
    { commandId: store.ports.ids.id("cmd"), name, args: { n: store.ports.ids.next() }, actor },
    (ctx) => {
      const { result, ...writes } = handler(ctx);
      return { result: result ?? null, ...writes };
    },
  );
}

function taskRow(store: Store, taskId: TaskId): StateRow | undefined {
  return store.snapshot(["tasks"]).rows.find((row) => row.entity === "task" && row.id === taskId);
}

export const storedMandate = (store: Store, taskId: TaskId): Mandate | undefined => mandateOf(taskRow(store, taskId));
