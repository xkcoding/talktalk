import type { EntityId } from "@talktalk/protocol";

import type { StoreHooks } from "../../store/sql.ts";
import type { Store } from "../../store/store.ts";
import type { FieldPatch, JsonObject } from "../../store/types.ts";
import { registerCandidates } from "../candidate-records.ts";
import { attentionStates } from "../catalogue.ts";
import { registerAttentionObserver } from "../observer.ts";
import { attentionFixture } from "./fixture.ts";

export function observedFixture(hooks: StoreHooks = {}, states = attentionStates) {
  const fixture = attentionFixture(hooks);
  registerCandidates(fixture.registry);
  registerAttentionObserver(fixture.registry, undefined, states);
  return fixture;
}

export function originFields(store: Store): JsonObject {
  return {
    taskId: store.ports.ids.id("task"),
    attemptId: store.ports.ids.id("attempt"),
    generation: 1,
    requestKey: `${store.ports.ids.id("lane")}/1/n1`,
    agent: "Codex",
    lane: "lane-a",
    changeId: "attention-notifications",
    text: "Continue?",
    options: [{ id: "yes", label: "继续" }],
    tier: 3,
    candidate: { candidateSha: "a".repeat(40) },
    pr: { number: 1, ci: "green" },
  };
}
export async function enter(
  store: Store,
  entity: EntityId,
  id: string,
  state: string,
  fields = originFields(store),
  reason?: string,
) {
  return store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "test.enter", actor: "code:test", args: {} },
    () => ({
      result: null,
      changes: [
        { op: "insert", entity, id, state, fields, ...(reason === undefined ? {} : { reason }), decider: "code:test" },
      ],
    }),
  );
}
export async function move(
  store: Store,
  entity: EntityId,
  id: string,
  state: string,
  reason?: string,
  fields: FieldPatch = {},
  decider = "code:test",
) {
  return store.commit({ commandId: store.ports.ids.id("cmd"), name: "test.move", actor: decider, args: {} }, (ctx) => {
    const row = ctx.get(entity, id);
    if (!row) throw new Error("missing origin");
    return {
      result: null,
      changes: [
        { op: "update", entity, id, expectedVersion: row.version, state, reason: reason ?? null, fields, decider },
      ],
    };
  });
}
