import { Database } from "bun:sqlite";
// Stored templates are untrusted on read (Codex review of task 1.4): a record that does not pass the
// full save-time validation, or whose SQL fields do not parse, is a hold for the owner on read and
// `template_invalid` on save — never a mandate source, never a throw.
import { describe, expect, test } from "bun:test";

import type { Store } from "../../store/store.ts";
import type { JsonObject, JsonValue, ReadContext, RecordRow } from "../../store/types.ts";
import { scope, tid } from "../testing/builders.ts";
import { authzStore, commitAs } from "../testing/store.ts";
import type { TemplateScopeValue } from "./model.ts";
import {
  saveTemplateWrites,
  TEMPLATE_RECORD_KIND,
  TEMPLATES_TOPIC,
  templateInSnapshot,
  templateInStore,
  templateInTransaction,
  templateVersionInStore,
} from "./store.ts";

const REPO = tid("repo", 1);
const KEY = `${REPO}:change`;
const BUDGET = { maxTurns: 40, maxFixRounds: 2, wallClockMs: 3_600_000 };
const SECRET = { credentialId: tid("cred", 1), envName: "TOKEN" };
const CONFIRMED = { confirmationId: "c1", tier: 3, credentialIds: [tid("cred", 1)], at: "2026-12-11T00:00:00.000Z" };

/** Fields of a stored template that decode structurally; `overrides` makes them invalid as policy. */
function storedFields(scopeOverrides: Partial<TemplateScopeValue>, extra: JsonObject = {}): JsonObject {
  return {
    templateId: tid("template", 1),
    repoId: REPO,
    taskKind: "change",
    scope: { ...scope({ prefixAllowlist: [["ls"]], ...scopeOverrides }) },
    budget: BUDGET,
    credentialConfirmation: null,
    ...extra,
  };
}

async function storeRecord(store: Store, fields: JsonObject): Promise<void> {
  const outcome = await commitAs(store, "owner", "seed", () => ({
    records: [{ op: "insert", kind: TEMPLATE_RECORD_KIND, id: KEY, fields, decider: "owner" }],
  }));
  if (!outcome.ok) throw new Error("seed failed");
}

const lookup = (store: Store) => templateInSnapshot(store.snapshot([TEMPLATES_TOPIC]), REPO, "change");

function save(store: Store) {
  return commitAs(store, "owner", "template.save", (ctx) => {
    const draft = {
      repoId: REPO,
      taskKind: "change" as const,
      scope: scope({ prefixAllowlist: [["ls"]] }),
      budget: BUDGET,
    };
    const saved = saveTemplateWrites(ctx, draft, {
      actor: ctx.command.actor,
      newId: () => tid("template", 2),
      at: ctx.at,
    });
    const result: JsonValue = saved.ok ? { version: saved.template.version } : { error: saved.error.code };
    return saved.ok ? { ...saved.writes, result } : { result };
  });
}

describe("review r8 #1: a stored template must pass the full save-time validation on every read", () => {
  test.each([
    { name: "credential refs with no confirmation", fields: storedFields({ secrets: [SECRET] }) },
    {
      name: "a confirmation covering other credentials",
      fields: storedFields(
        { secrets: [SECRET] },
        { credentialConfirmation: { ...CONFIRMED, credentialIds: [tid("cred", 2)] } },
      ),
    },
    { name: "a confirmation with no credential refs", fields: storedFields({}, { credentialConfirmation: CONFIRMED }) },
    { name: "an interpreter prefix", fields: storedFields({ prefixAllowlist: [["bun"]] }) },
    { name: "an unvetted prefix", fields: storedFields({ prefixAllowlist: [["cat"]] }) },
    { name: "an external effect", fields: storedFields({ externalEffects: ["push"] }) },
  ])("r8 #1: a stored template with $name is a hold on read and template_invalid on save", async ({ fields }) => {
    const { store } = authzStore();
    await storeRecord(store, fields);
    expect(lookup(store)).toMatchObject({ ok: false, hold: { reason: "template_missing" } });
    expect(await save(store)).toMatchObject({ ok: true, value: { error: "template_invalid" } });
  });

  test("r8 #1 (control): a stored template with confirmed credential refs is read", async () => {
    const { store } = authzStore();
    await storeRecord(store, storedFields({ secrets: [SECRET] }, { credentialConfirmation: CONFIRMED }));
    expect(lookup(store)).toMatchObject({ ok: true, template: { version: 1 } });
  });
});

describe("review r8 #3: corrupt stored fields are a hold on read and template_invalid on save, never a throw", () => {
  test.each(["null", "[]", '"x"', "{not json"])("r8 #3: with fields %s in SQL", async (raw) => {
    const { store, path } = authzStore();
    expect(await save(store)).toMatchObject({ ok: true, value: { version: 1 } });
    const db = new Database(path);
    db.run("UPDATE authz_templates SET fields = ? WHERE id = ?", [raw, KEY]);
    db.close();
    expect(templateInStore(store, REPO, "change")).toMatchObject({ ok: false, hold: { reason: "template_missing" } });
    expect(templateVersionInStore(store, REPO, "change", 1)).toBeUndefined();
    const inTransaction = await commitAs(store, "owner", "probe", (ctx) => ({
      result: templateInTransaction(ctx, REPO, "change").ok,
    }));
    expect(inTransaction).toMatchObject({ ok: true, value: false });
    expect(await save(store)).toMatchObject({ ok: true, value: { error: "template_invalid" } });
  });

  test("r8 #3 (control): an intact store is read through templateInStore", async () => {
    const { store } = authzStore();
    await save(store);
    expect(templateInStore(store, REPO, "change")).toMatchObject({ ok: true, template: { version: 1 } });
    expect(templateVersionInStore(store, REPO, "change", 1)).toMatchObject({ version: 1 });
  });
});

/** A record that reads fine from the store but whose validation hits a programming error. */
const faulty = (id: string): RecordRow => ({
  kind: TEMPLATE_RECORD_KIND,
  id,
  version: 1,
  asOf: "2026-12-11T00:00:00.000Z",
  get fields(): JsonObject {
    throw new TypeError("injected programming error");
  },
});

describe("review r9 #1: only the store's decode failure is a corrupt template; other errors propagate", () => {
  test("r9 #1: an injected TypeError during validation propagates from templateInStore and templateVersionInStore", async () => {
    const { store } = authzStore();
    const source = {
      snapshot: (topics: readonly string[]) => ({
        ...store.snapshot(topics),
        records: [faulty(KEY), faulty(`${KEY}@v1`)],
      }),
    };
    expect(() => templateInStore(source, REPO, "change")).toThrow("injected programming error");
    expect(() => templateVersionInStore(source, REPO, "change", 1)).toThrow("injected programming error");
  });

  test("r9 #1: an injected TypeError during validation propagates from templateInTransaction and saveTemplateWrites", async () => {
    const { store } = authzStore();
    const draft = {
      repoId: REPO,
      taskKind: "change" as const,
      scope: scope({ prefixAllowlist: [["ls"]] }),
      budget: BUDGET,
    };
    for (const read of [
      (ctx: ReadContext) => ({ result: templateInTransaction(ctx, REPO, "change").ok }),
      (ctx: ReadContext) => {
        const saved = saveTemplateWrites(ctx, draft, { actor: "owner", newId: () => tid("template", 1), at: ctx.at });
        return { result: saved.ok };
      },
    ]) {
      const outcome = await commitAs(store, "owner", "probe", (ctx) => read({ ...ctx, record: () => faulty(KEY) }));
      expect(outcome).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("injected programming error") },
      });
    }
  });
});
