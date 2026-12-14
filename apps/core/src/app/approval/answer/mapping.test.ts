import { expect, test } from "bun:test";

import { decisionResponse } from "../../../adapters/codex/decisions.ts";
import { receive } from "../decide/route.ts";
import { ask, effects, entryFor, env } from "../testing/actions.ts";
import { apply, fixture, opened, origin } from "../testing/fixture.ts";
import { network, choose, items } from "../testing/owner.ts";
import { deliver, mapDecision } from "./mapping.ts";
test.each(["allow_once", "allow_for_task", "deny"] as const)(
  "INV-ADAPTER-004: %s mapping through Codex renderer",
  async (choice) => {
    const h = await fixture();
    await network(h.store);
    expect((await choose(h.store, choice)).ok).toBe(true);
    const row = effects(h)[0];
    if (!row) throw Error("missing effect");
    const wire: unknown[] = [];
    await deliver(
      { ...row, attempt: 1, claimEpoch: 1 },
      {
        identity: origin,
        async respond(answer, context) {
          if (answer.kind !== "decision") throw Error();
          const rendered = decisionResponse(
            { ...entryFor(opened(), "curl"), effect: context, state: "sending", authorizedDecision: answer.decision },
            { kind: "decision", by: "owner", decision: answer.decision },
          );
          if (!rendered.ok) throw Error();
          wire.push(rendered.value);
          return { ok: true, value: { outboxId: row.id, delivery: "accepted_locally" } };
        },
      },
    );
    expect(wire).toEqual([{ decision: choice === "deny" ? "decline" : "accept" }]);
    h.store.close();
  },
);
test("INV-ADAPTER-004: mapping rejects session, amendment and unoffered decisions", () => {
  for (const choice of ["acceptForSession", "acceptWithExecpolicyAmendment", "cancel", "other"])
    expect(mapDecision(choice, undefined)).toBeUndefined();
  expect(mapDecision("deny", ["accept"])).toBeUndefined();
  expect(mapDecision("allow_once", ["decline"])).toBeUndefined();
});
test("INV-AUTHZ-001: mapping never assumes a default port without independent evidence", async () => {
  const { store } = await fixture(),
    event = opened();
  const entry = entryFor(event, "", {
    request: {
      command: "curl https://api.example.com",
      cwd: env.worktree,
      network: { host: "api.example.com", protocol: "https" },
    },
    problems: [],
    redacted: false,
  });
  await apply(store, (ctx) => receive(ctx, event, env, { ...entry, network: true }));
  expect(items(store)[0]?.options.map((o) => o.id)).toEqual(["allow_once", "deny"]);
  expect(items(store)[0]?.context.text).toContain("端口未知");
  store.close();
});
test("INV-ADAPTER-004: mapping never auto-allows an unavailable accept", async () => {
  const h = await fixture();
  await ask(h.store, "pwd", { ...opened(), availableDecisions: ["decline"] });
  expect(effects(h)).toEqual([]);
  expect(items(h.store)[0]?.options.map((o) => o.id)).toEqual(["deny"]);
  h.store.close();
});
