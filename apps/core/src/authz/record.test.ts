import { describe, expect, test } from "bun:test";

import { REDACTED, Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { query } from "../store/testing/fixture.ts";
import { appendGrant } from "./grants/append.ts";
import { mandateCreation } from "./mandate/persist.ts";
import { decide } from "./pipeline/decide.ts";
import { answerAudit, decisionAudit } from "./record.ts";
import { secretScanner } from "./rules/classify.ts";
import { AT, execAction, mandate, tid } from "./testing/builders.ts";
import { authzStore, commitAs, storedMandate } from "./testing/store.ts";

/** A fabricated GitHub-style value (C3 corpus); it never authenticates anywhere. */
const SYNTHETIC = ["ghp", "synthetic123456789"].join("_");
const clone = execAction(["git", "clone", `https://x:${SYNTHETIC}@github.com/o/r`]);
const REQUEST = "lane_00000000000000000000000001/1/n7";

describe("decision records are redacted", () => {
  test("redact: a secret in argv is stored as a marker and the decision still carries reason credential", async () => {
    const redactor = new Redactor();
    const held = mandate();
    const decision = decide({ action: clone, mandate: held, secretFound: secretScanner(redactor) });
    expect(decision).toMatchObject({ outcome: "owner", tier: 3 });
    expect(decision.reasons).toContain("credential");
    const audit = decisionAudit({ decision, action: clone, requestRef: REQUEST, mandateId: held.id, redactor });
    const { store, path } = authzStore();
    expect(await commitAs(store, "code:authz.test", "approval.open", () => ({ audit: [audit] }))).toMatchObject({
      ok: true,
    });
    const rows = query(path, "SELECT refs, decider, reason FROM audit WHERE entity = 'authz_decision'");
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(SYNTHETIC);
    expect(stored).toContain(REDACTED);
    expect(rows[0]).toMatchObject({
      decider: "rule:authz.pending-owner",
      reason: expect.stringContaining("credential"),
    });
  });

  test("redact: an injected exact value is redacted from the record and makes the action credential", () => {
    const redactor = new Redactor();
    const value = SecretValue.fromText("injected-exact-value-1");
    redactor.register(value);
    value.dispose();
    const action = execAction(["curl", "-H", "X-Key: injected-exact-value-1", "https://api.example.com"]);
    const decision = decide({ action, mandate: mandate(), secretFound: secretScanner(redactor) });
    expect(decision.reasons).toContain("credential");
    const audit = decisionAudit({ decision, action, requestRef: REQUEST, mandateId: null, redactor });
    expect(JSON.stringify(audit)).not.toContain("injected-exact-value-1");
  });

  test("redact: a grant is never created for an action carrying a secret, so no secret reaches the mandate", async () => {
    const { store } = authzStore();
    const created = mandateCreation(mandate());
    await commitAs(store, "owner", "task.dispatch", () => ({
      changes: [
        { op: "insert", entity: "task", id: tid("task", 1), state: "queued", fields: created.fields, decider: "owner" },
      ],
      audit: [created.audit],
    }));
    const outcome = await commitAs(store, "owner", "attention.answer", (ctx) => {
      const change = appendGrant(ctx, {
        taskId: tid("task", 1),
        expectedVersion: 1,
        actor: "owner",
        ref: "x",
        action: clone,
        approvalId: tid("approval", 1),
        grantId: tid("grant", 1),
        at: AT,
      });
      return { ...change.writes, result: change.ok ? null : change.error.code };
    });
    expect(outcome).toMatchObject({ ok: true, value: "not_grantable" });
    expect(JSON.stringify(storedMandate(store, tid("task", 1)))).not.toContain(SYNTHETIC);
  });

  test("redact: a classification error is recorded with its error code", () => {
    const decision = decide({ action: { ...clone, kind: "teleport" }, mandate: mandate() });
    const audit = decisionAudit({
      decision,
      action: undefined,
      requestRef: REQUEST,
      mandateId: null,
      redactor: new Redactor(),
    });
    expect(audit).toMatchObject({
      decider: "code:authz.error.unknown_kind",
      to: "owner",
      refs: { errorCode: "unknown_kind" },
    });
  });

  test("redact: the owner's answer is stored with the redacted normalized action", () => {
    const audit = answerAudit({
      approvalId: tid("approval", 1),
      answer: "allow_once",
      action: clone,
      redactor: new Redactor(),
    });
    expect(audit).toMatchObject({
      entity: "authz_answer",
      to: "allow_once",
      decider: "owner",
      refs: { action: { kind: "exec" } },
    });
    expect(JSON.stringify(audit)).not.toContain(SYNTHETIC);
  });
});
