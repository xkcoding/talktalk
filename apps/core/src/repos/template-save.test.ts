import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { TemplateScope } from "@talktalk/protocol";

import { templateInStore } from "../authz/templates/store.ts";
import { template, tid } from "../authz/testing/builders.ts";
import { saveTemplate } from "./template-save.ts";
import { setup } from "./testing.ts";

async function fixture() {
  const { store, commands, run, add, rows, ports } = setup();
  commands.register("template.save", saveTemplate);
  const { id: repoId } = await add();
  const { scope, budget, taskKind } = template();
  const draft = { repoId, scope, budget, taskKind };
  const records = () => store.snapshot(["authz.templates", "templates"]).records;
  async function save(patch: object = {}, credentialConfirmation?: unknown) {
    const before = records();
    const commandId = ports.ids.id("cmd");
    const result = await run("template.save", { template: { ...draft, ...patch }, credentialConfirmation }, commandId);
    if (!result.ok) expect(records()).toEqual(before);
    const dispatch = templateInStore(store, repoId, taskKind);
    const mirrors = rows().filter((row) => row.entity === "template");
    if (dispatch.ok) {
      const { id, version } = dispatch.template;
      const wire = TemplateScope.decode(dispatch.template.scope);
      if (!wire.ok) throw Error("invalid scope");
      expect(mirrors).toMatchObject([
        { id, version, repoId, taskKind, scope: wire.value, budget: dispatch.template.budget },
      ]);
      expect(mirrors[0]?.scope).toEqual(wire.value);
      if (result.ok) expect(result.value).toEqual({ templateId: id, version });
    } else expect(mirrors).toEqual([]);
    return { result, dispatch, commandId };
  }
  return { save, store, scope, budget };
}
test("save and revise under the same id without cross-kind collisions", async () => {
  const { save, store, budget } = await fixture();
  const first = await save();
  if (!first.dispatch.ok) throw Error("missing template");
  const templateId = first.dispatch.template.id;
  expect(first.result).toMatchObject({ ok: true, value: { templateId, version: 1 } });
  expect((await save({ budget: { ...budget, maxTurns: 17 } })).result).toMatchObject({
    ok: true,
    value: { templateId, version: 2 },
  });
  expect((await save({ templateId, taskKind: "free" })).result).toMatchObject({
    ok: false,
    error: { code: "invalid_args", details: { field: "template.templateId" } },
  });
  store.close();
});
test("refuse unknown repo, interpreter and missing or incomplete confirmations", async () => {
  const { save, store, scope } = await fixture();
  expect((await save({ repoId: tid("repo", 99) })).result).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect((await save({ scope: { ...scope, prefixAllowlist: [["python3"]] } })).result).toMatchObject({
    ok: false,
    error: { code: "invalid_args", details: { field: "template.scope.prefixAllowlist[0]" } },
  });
  const secrets = [1, 2].map((i) => ({ credentialId: tid("cred", i), envName: "REF_" + i }));
  const patch = { scope: { ...scope, secrets } };
  const confirmation = { tier: 3, credentialIds: [tid("cred", 1)] };
  for (const given of [undefined, confirmation])
    expect((await save(patch, given)).result).toMatchObject({ ok: false, error: { code: "not_permitted" } });
  const one = { scope: { ...scope, secrets: secrets.slice(0, 1) } };
  const { dispatch, commandId, result } = await save(one, confirmation);
  expect(result).toMatchObject({ ok: true });
  expect(dispatch).toMatchObject({
    ok: true,
    template: {
      credentialConfirmation: { ...confirmation, confirmationId: commandId },
      scope: { tools: [], externalEffects: [] },
    },
  });
  expect((await save(one)).result).toMatchObject({ ok: true });
  expect((await save(patch)).result).toMatchObject({ ok: false, error: { code: "not_permitted" } });
  store.close();
});
test("single writer for private templates and their public mirrors", () => {
  const root = join(import.meta.dir, "..");
  const writers: string[] = [],
    callers: string[] = [];
  for (const file of new Bun.Glob("**/*.ts").scanSync({ cwd: root })) {
    if (file.endsWith(".test.ts")) continue;
    const source = readFileSync(join(root, file), "utf8");
    if (/\bTEMPLATE_RECORD_KIND\b|["'`]authz\.template["'`]/.test(source)) writers.push(file);
    // The dispatch test database seeds a private policy directly. Pin its sole call.
    if (file === "dispatch/fixture.ts") {
      expect(source.match(/\bsaveTemplateWrites\s*\(/g)).toHaveLength(1);
      expect(source).toContain("saveTemplateWrites(ctx, policy,");
      continue;
    }
    if (file !== "authz/templates/store.ts" && /\bsaveTemplateWrites\b/.test(source)) callers.push(file);
  }
  expect(writers).toEqual(["authz/templates/store.ts"]);
  expect(callers).toEqual(["repos/template-save.ts"]);
}, 60_000);
