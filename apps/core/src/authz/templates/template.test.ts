import { describe, expect, test } from "bun:test";

import { instantiateMandate } from "../mandate/model.ts";
import { AT, instantiateInput, scope, tid } from "../testing/builders.ts";
import type { TemplateScopeValue } from "./model.ts";
import { emptyBook, saveTemplate, templateFor, type SaveOptions, type TemplateDraft } from "./template.ts";

const REPO = tid("repo", 1);
const CRED = tid("cred", 1);
const owner: SaveOptions = { actor: "owner", newId: () => tid("template", 9), at: AT };

const draft = (overrides: Partial<TemplateScopeValue> = {}, maxFixRounds = 2): TemplateDraft => ({
  repoId: REPO,
  taskKind: "change",
  scope: scope({ prefixAllowlist: [["git", "status"], ["ls"]], ...overrides }),
  budget: { maxTurns: 40, maxFixRounds, wallClockMs: 3_600_000 },
});

describe("template save-time validation", () => {
  test.each(
    [["bun"], ["make"], ["npm", "run"], ["sh"], ["./bin/tool"], ["env"], ["xargs"], ["find", "."], ["npx"]].map(
      (entry) => ({ entry, text: entry.join(" ") }),
    ),
  )("INV-AUTHZ-002: an interpreter in the prefix allowlist ($text) is rejected naming the entry", ({ entry }) => {
    const book = emptyBook();
    const result = saveTemplate(book, draft({ prefixAllowlist: [["git", "status"], entry] }), owner);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "interpreter_in_prefix_allowlist", field: "scope.prefixAllowlist[1]" },
    });
    expect(result.ok ? "" : result.error.message).toContain(entry.join(" "));
    expect(result.book).toBe(book);
  });

  test.each([
    { name: "an external effect", value: draft({ externalEffects: ["push"] }), field: "scope.externalEffects" },
    { name: "3 fix rounds", value: draft({}, 3), field: "budget.maxFixRounds" },
  ])(
    "INV-AUTHZ-011: a template with $name is rejected on save and the stored template is unchanged",
    ({ value, field }) => {
      const first = saveTemplate(emptyBook(), draft(), owner);
      if (!first.ok) throw new Error(first.error.message);
      const result = saveTemplate(first.book, value, owner);
      expect(result).toMatchObject({ ok: false, error: { code: "mandate_bounds", field } });
      expect(result.book).toBe(first.book);
      expect(templateFor(result.book, REPO, "change")).toMatchObject({ ok: true, template: { version: 1 } });
    },
  );

  test("a non-owner actor cannot save a template", () => {
    expect(saveTemplate(emptyBook(), draft(), { ...owner, actor: "agent" })).toMatchObject({
      ok: false,
      error: { code: "not_owner" },
    });
  });

  test("credential refs save only with the owner's tier-3 confirmation of exactly those refs; the version increments", () => {
    const withSecret = draft({ secrets: [{ credentialId: CRED, envName: "NPM_TOKEN" }] });
    const first = saveTemplate(emptyBook(), draft(), owner);
    if (!first.ok) throw new Error(first.error.message);
    expect(saveTemplate(first.book, withSecret, owner)).toMatchObject({
      ok: false,
      error: { code: "credential_confirmation_required" },
    });
    const wrong = { confirmationId: "conf_1", tier: 3 as const, credentialIds: [tid("cred", 2)] };
    expect(saveTemplate(first.book, withSecret, { ...owner, confirmation: wrong })).toMatchObject({ ok: false });
    const confirmation = { confirmationId: "conf_1", tier: 3 as const, credentialIds: [CRED] };
    const saved = saveTemplate(first.book, withSecret, { ...owner, confirmation });
    expect(saved).toMatchObject({
      ok: true,
      template: { version: 2, credentialConfirmation: { tier: 3, credentialIds: [CRED] } },
    });
    expect(saved.ok && saved.audit[0]).toMatchObject({
      from: "v1",
      to: "v2",
      decider: "owner",
      refs: { credentialConfirmation: { tier: 3 } },
    });
  });
});

describe("no template means hold for the owner", () => {
  test("a dispatch to a repo without a change template is held once with a stable dedupe key", () => {
    const lookup = templateFor(emptyBook(), REPO, "change");
    expect(lookup).toEqual({
      ok: false,
      hold: {
        reason: "template_missing",
        repoId: REPO,
        taskKind: "change",
        dedupeKey: `template_missing:${REPO}:change`,
      },
    });
    expect(templateFor(emptyBook(), REPO, "change")).toEqual(lookup);
  });

  test("a mandate keeps the template version it was copied from after the template changes", () => {
    const v1 = saveTemplate(emptyBook(), draft(), owner);
    if (!v1.ok) throw new Error(v1.error.message);
    const running = instantiateMandate(instantiateInput({ template: v1.template }));
    const v2 = saveTemplate(v1.book, draft({ prefixAllowlist: [["git", "status"]] }), owner);
    expect(v2).toMatchObject({ ok: true, template: { id: v1.template.id, version: 2 } });
    expect(running).toMatchObject({
      ok: true,
      mandate: { template: { version: 1 }, scope: { prefixAllowlist: [["git", "status"], ["ls"]] } },
    });
  });
});
