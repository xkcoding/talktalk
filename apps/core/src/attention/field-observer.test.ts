import { expect, test } from "bun:test";

import { Redactor } from "../secrets/redaction.ts";
import { observeAttention } from "./observer.ts";
import { verifyFirstGreen } from "./testing/ci-first-green.ts";

// Explicit opt-in dependency acceptance, selected by testing/ci-first-green.ts. It is deliberately
// absent from normal gate discovery until store-observer-field-updates merges; task 1.3a stays open.
if (process.env["TT_ATTENTION_FIELD_ACCEPTANCE"] === "1")
  test("store-field-update-acceptance: CI first green creates one candidate", () => verifyFirstGreen());

test("INV-NOTIFY-001: anticipated fieldsChanged callback derives CI first-green writes (store delivery pending)", async () => {
  await verifyFirstGreen(async (store, entity, id, state, reason, fields = {}, decider = "code:test") =>
    store.commit({ commandId: store.ports.ids.id("cmd"), name: "test.futureHook", actor: decider, args: {} }, (ctx) => {
      const before = ctx.get(entity, id);
      if (!before) throw new Error("missing origin");
      const projected = { ...before, fields: { ...before.fields, ...fields }, version: before.version + 1 };
      // Explicitly model the agreed future callback. This does not verify store delivery of it.
      const writes = observeAttention(
        { ...ctx, get: (e, key) => (e === entity && key === id ? projected : ctx.get(e, key)) },
        {
          entity,
          id,
          from: state,
          to: state,
          fromReason: before.reason ?? null,
          reason: reason ?? null,
          version: projected.version,
          decider,
          fieldsChanged: ["pr"],
        },
        new Redactor(),
      );
      expect(writes.changes).toBeUndefined();
      return {
        ...writes,
        result: null,
        changes: [{ op: "update", entity, id, state, fields, expectedVersion: before.version, decider }],
      };
    }),
  );
});
