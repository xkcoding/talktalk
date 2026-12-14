import { test, expect } from "bun:test";

import { ask, effects } from "../testing/actions.ts";
import { fixture, opened, origin } from "../testing/fixture.ts";
test.each([
  ["pwd", "accept", "rule:mandate.exec.allow"],
  ["echo hello", "decline", "rule:mandate.exec.deny[0]"],
])(
  "INV-APPROVAL-004: automatic %s uses authorization and writes one audit and trace",
  async (command, decision, decider) => {
    const h = await fixture();
    await ask(h.store, command);
    await ask(h.store, command);
    expect(effects(h)).toMatchObject([
      { class: "once", payload: { answer: { requestKey: opened().requestKey, decision } } },
    ]);
    expect(h.store.auditTrail("authz_decision", opened().requestKey)).toMatchObject([
      { decider, refs: { action: { argv: command.split(" ") } } },
    ]);
    expect(h.store.auditTrail("trace", origin.taskId)).toMatchObject([{ decider, to: decision }]);
    expect(h.store.snapshot(["attention", "approvals"]).records).toHaveLength(0);
    h.store.close();
  },
);
