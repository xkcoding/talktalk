import { describe, expect, test } from "bun:test";

import { instantiateInput, scope, template, tid, WORKTREE } from "../testing/builders.ts";
import { decodeMandate, instantiateMandate, mandateAuthorizes } from "./model.ts";

describe("INV-AUTHZ-011 mandate content bounds", () => {
  test.each([
    {
      name: "3 fix rounds",
      tpl: template({ budget: { maxTurns: 1, maxFixRounds: 3, wallClockMs: 1 } }),
      field: "budget.maxFixRounds",
    },
    {
      name: "an external effect",
      tpl: template({ scope: scope({ externalEffects: ["push"] }) }),
      field: "scope.externalEffects",
    },
  ])("INV-AUTHZ-011: a template with $name is refused with a typed error naming the field", ({ tpl, field }) => {
    const result = instantiateMandate(instantiateInput({ template: tpl }));
    expect(result).toMatchObject({ ok: false, error: { code: "mandate_bounds", field } });
  });

  test("INV-AUTHZ-011: version 1 records subject, grantedBy, intent, template@version, scope, budget, gaps", () => {
    const result = instantiateMandate(instantiateInput());
    if (!result.ok) throw new Error(result.error.message);
    const { mandate } = result;
    expect(mandate).toMatchObject({
      version: 1,
      subject: { kind: "task", id: tid("task", 1) },
      grantedBy: { kind: "owner_action", ref: tid("cmd", 1) },
      intent: "explicit",
      template: { id: tid("template", 1), version: 1 },
      budget: { maxFixRounds: 2 },
      expiresAt: null,
      grants: [],
    });
    expect(mandate.scope).toMatchObject({ worktree: WORKTREE, externalEffects: [], writePaths: [`${WORKTREE}/**`] });
    expect(decodeMandate(mandate)).toEqual(mandate);
  });

  test.each([
    { name: "maxFixRounds above 2", patch: { budget: { maxTurns: 1, maxFixRounds: 3, wallClockMs: 1 } } },
    { name: "a non-empty externalEffects", patch: { scope: { externalEffects: ["merge"] } } },
    { name: "a missing field", patch: { grants: undefined } },
  ])("INV-AUTHZ-011: a stored mandate with $name does not decode (fail closed)", ({ patch }) => {
    const result = instantiateMandate(instantiateInput());
    if (!result.ok) throw new Error(result.error.message);
    const stored = { ...result.mandate, ...patch, scope: { ...result.mandate.scope, ...patch.scope } };
    expect(decodeMandate(stored)).toBeUndefined();
  });
});

test("an inferred mandate authorizes nothing until the owner confirms it", () => {
  const inferred = instantiateMandate(instantiateInput({ intent: "inferred" }));
  const explicit = instantiateMandate(instantiateInput({ intent: "explicit" }));
  if (!inferred.ok || !explicit.ok) throw new Error("instantiation failed");
  expect(mandateAuthorizes(inferred.mandate)).toBe(false);
  expect(mandateAuthorizes(explicit.mandate)).toBe(true);
});
