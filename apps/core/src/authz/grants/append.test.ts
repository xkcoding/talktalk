import { describe, expect, test } from "bun:test";

import type { TaskId } from "@talktalk/protocol";

import type { Store } from "../../store/store.ts";
import type { Action } from "../action.ts";
import { mandateCreation } from "../mandate/persist.ts";
import { decide } from "../pipeline/decide.ts";
import { AT, execAction, mandate, networkAction, tid } from "../testing/builders.ts";
import { authzStore, commitAs, storedMandate } from "../testing/store.ts";
import { appendGrant } from "./append.ts";
import { matcherFor, matches } from "./match.ts";

const T1 = tid("task", 1);
const T2 = tid("task", 2);
// Round 4: only vetted programs are grantable without a digest; `cat` outside the worktree is tier 1.
const curl = execAction(["cat", "/tmp/notes.txt"]);

async function dispatched(): Promise<Store> {
  const { store } = authzStore();
  for (const [n, taskId] of [T1, T2].entries()) {
    const created = mandateCreation(
      mandate({ mandateId: tid("mandate", n + 1), subject: { kind: "task", id: taskId } }),
    );
    await commitAs(store, "owner", "task.dispatch", () => ({
      changes: [
        { op: "insert", entity: "task", id: taskId, state: "queued", fields: created.fields, decider: "owner" },
      ],
      audit: [created.audit],
    }));
  }
  return store;
}

const answer = (store: Store, taskId: TaskId, action: Action, actor = "owner") =>
  commitAs(store, actor, "attention.answer", (ctx) => {
    const change = appendGrant(ctx, {
      taskId,
      expectedVersion: 1,
      actor: ctx.command.actor,
      ref: tid("approval", 1),
      action,
      approvalId: tid("approval", 1),
      grantId: tid("grant", 1),
      at: AT,
    });
    return { ...change.writes, result: change.ok ? { version: change.mandate.version } : { error: change.error.code } };
  });

describe("INV-AUTHZ-010 grants come from the owner's Allow for task on tier 1-2 actions", () => {
  test("INV-AUTHZ-003: an owner Allow for task appends the grant and bumps the version once, audited with the approval id", async () => {
    const store = await dispatched();
    expect(await answer(store, T1, curl)).toMatchObject({ ok: true, value: { version: 2 } });
    const held = storedMandate(store, T1);
    expect(held?.grants).toMatchObject([
      { id: tid("grant", 1), approvalId: tid("approval", 1), createdBy: "owner", at: AT },
    ]);
    expect(held?.grants[0]?.matcher).toEqual(matcherFor(curl));
    const audit = store.auditTrail("mandate", tid("mandate", 1)).find((row) => row.to === "v2");
    expect(audit).toMatchObject({ actor: "owner", reason: "grant", refs: { approvalId: tid("approval", 1) } });
    expect(decide({ action: curl, mandate: held })).toMatchObject({ outcome: "allow", decider: { kind: "grant" } });
  });

  test("INV-AUTHZ-010: a grant does not cross tasks", async () => {
    const store = await dispatched();
    await answer(store, T1, curl);
    expect(decide({ action: curl, mandate: storedMandate(store, T2) })).toMatchObject({ outcome: "owner" });
  });

  test("INV-AUTHZ-010: a network grant is per destination (port and protocol included)", async () => {
    const store = await dispatched();
    expect(await answer(store, T1, networkAction("api.example.com", 443, "https", "GET"))).toMatchObject({
      ok: true,
      value: { version: 2 },
    });
    const held = storedMandate(store, T1);
    expect(decide({ action: networkAction("api.example.com", 443, "https", "GET"), mandate: held })).toMatchObject({
      outcome: "allow",
    });
    expect(decide({ action: networkAction("api.example.com", 8443, "https", "GET"), mandate: held })).toMatchObject({
      outcome: "owner",
    });
    expect(decide({ action: networkAction("api.example.com", 443, "http", "GET"), mandate: held })).toMatchObject({
      outcome: "owner",
    });
  });

  test.each([
    { name: "a tier-3 force push", action: execAction(["git", "push", "--force", "origin", "x"]) },
    { name: "an inherent external push", action: execAction(["git", "push", "origin", "x"]) },
    { name: "an interpreter without a digest", action: execAction(["make", "deploy"], { interpreter: true }) },
    { name: "a sandbox widening", action: { ...curl, kind: "sandbox_widen", argv: [] } },
    { name: "a program not on the vetted list", action: execAction(["curl", "-sS", "https://api.example.com/x"]) },
  ])(
    "INV-AUTHZ-010: Allow for task on $name is rejected with a typed error and nothing changes",
    async ({ action }) => {
      const store = await dispatched();
      expect(await answer(store, T1, action)).toMatchObject({ ok: true, value: { error: "not_grantable" } });
      expect(storedMandate(store, T1)).toMatchObject({ version: 1, grants: [] });
    },
  );

  test("INV-AUTHZ-003: a non-owner cannot append a grant", async () => {
    const store = await dispatched();
    expect(await answer(store, T1, curl, "agent")).toMatchObject({ ok: true, value: { error: "not_owner" } });
    expect(storedMandate(store, T1)?.grants).toEqual([]);
  });
});

describe("INV-AUTHZ-007 non-interpreter grants match exactly", () => {
  const ls = execAction(["ls", "src"]);
  const matcher = matcherFor(ls);
  test.each([
    { name: "the same argv and cwd", action: ls, expected: true },
    { name: "an extra argument", action: execAction(["ls", "src", "docs"]), expected: false },
    { name: "a shorter argv", action: execAction(["ls"]), expected: false },
    { name: "another cwd", action: execAction(["ls", "src"], { cwd: "/other" }), expected: false },
    {
      name: "the same argv run as an interpreter",
      action: execAction(["ls", "src"], { interpreter: true, contentDigest: `sha256:${"a".repeat(64)}` }),
      expected: false,
    },
  ])("INV-AUTHZ-007: a grant for `ls src` vs $name → $expected", ({ action, expected }) => {
    if (matcher === undefined) throw new Error("ls is grantable");
    expect(matches(matcher, action)).toBe(expected);
  });
});
