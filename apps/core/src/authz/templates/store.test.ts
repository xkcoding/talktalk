// Templates persisted through the core store (design.md D7; task 1.4): one versioned record per (repo,
// task kind), validated on save, superseded by each new version, read back after a restart, and the
// "no template → hold for owner" result read from the store snapshot.
import { describe, expect, test } from "bun:test";

import type { Store } from "../../store/store.ts";
import type { JsonObject, JsonValue } from "../../store/types.ts";
import { instantiateMandate } from "../mandate/model.ts";
import { instantiateInput, scope, tid } from "../testing/builders.ts";
import { authzStore, commitAs } from "../testing/store.ts";
import type { TemplateScopeValue } from "./model.ts";
import {
  saveTemplateWrites,
  TEMPLATE_RECORD_KIND,
  TEMPLATES_TOPIC,
  templateInSnapshot,
  templateInTransaction,
  templateVersionInSnapshot,
} from "./store.ts";
import type { SaveOptions, TemplateDraft } from "./template.ts";

const REPO = tid("repo", 1);
const BUDGET = { maxTurns: 40, maxFixRounds: 2, wallClockMs: 3_600_000 };
const draft = (overrides: Partial<TemplateScopeValue> = {}): TemplateDraft => ({
  repoId: REPO,
  taskKind: "change",
  scope: scope({ prefixAllowlist: [["ls"]], ...overrides }),
  budget: BUDGET,
});

/** Run `template.save` as `actor`; the result is the saved version or the error code. */
function save(
  store: Store,
  input: TemplateDraft,
  options: { actor?: string; expectedVersion?: number; confirmation?: SaveOptions["confirmation"] } = {},
) {
  return commitAs(store, options.actor ?? "owner", "template.save", (ctx) => {
    const saved = saveTemplateWrites(ctx, input, {
      actor: ctx.command.actor,
      newId: () => tid("template", 1),
      at: ctx.at,
      ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }),
      ...(options.confirmation === undefined ? {} : { confirmation: options.confirmation }),
    });
    const result: JsonValue = saved.ok ? { version: saved.template.version } : { error: saved.error.code };
    return saved.ok ? { ...saved.writes, result } : { result };
  });
}

const lookup = (store: Store) => templateInSnapshot(store.snapshot([TEMPLATES_TOPIC]), REPO, "change");

describe("task 1.4: templates persist in the store", () => {
  test("1.4: a saved template is read back from the snapshot, also after the store is reopened", async () => {
    const { store, path } = authzStore();
    expect(await save(store, draft())).toMatchObject({ ok: true, value: { version: 1 } });
    expect(lookup(store)).toMatchObject({ ok: true, template: { id: tid("template", 1), version: 1 } });
    store.close();
    const reopened = authzStore({ path }).store;
    expect(lookup(reopened)).toMatchObject({
      ok: true,
      template: { version: 1, scope: { prefixAllowlist: [["ls"]] } },
    });
  });

  test("1.4: a new version supersedes the old one; a mandate keeps the version it copied", async () => {
    const { store } = authzStore();
    await save(store, draft());
    const v1 = lookup(store);
    if (!v1.ok) throw new Error("v1 saved");
    const running = instantiateMandate(instantiateInput({ template: v1.template }));
    expect(await save(store, draft({ prefixAllowlist: [["pwd"]] }), { expectedVersion: 1 })).toMatchObject({
      ok: true,
      value: { version: 2 },
    });
    expect(lookup(store)).toMatchObject({ ok: true, template: { version: 2, scope: { prefixAllowlist: [["pwd"]] } } });
    const current = store.snapshot([TEMPLATES_TOPIC]).records.find((record) => record.id === `${REPO}:change`);
    expect(current).toMatchObject({ kind: TEMPLATE_RECORD_KIND, version: 2 });
    expect(running).toMatchObject({
      ok: true,
      mandate: { template: { version: 1 }, scope: { prefixAllowlist: [["ls"]] } },
    });
    expect(store.auditTrail(TEMPLATE_RECORD_KIND, `${REPO}:change`)).toHaveLength(2);
  });

  test.each([
    {
      name: "an interpreter in the prefix allowlist",
      input: draft({ prefixAllowlist: [["bun"]] }),
      code: "interpreter_in_prefix_allowlist",
    },
    { name: "an unvetted prefix", input: draft({ prefixAllowlist: [["cat"]] }), code: "prefix_not_vetted" },
    {
      name: "credential refs without confirmation",
      input: draft({ secrets: [{ credentialId: tid("cred", 1), envName: "TOKEN" }] }),
      code: "credential_confirmation_required",
    },
    { name: "an external effect", input: draft({ externalEffects: ["push"] }), code: "mandate_bounds" },
  ])("1.4: save-time validation is unchanged: $name is refused and nothing is written", async ({ input, code }) => {
    const { store } = authzStore();
    expect(await save(store, input)).toMatchObject({ ok: true, value: { error: code } });
    expect(store.snapshot([TEMPLATES_TOPIC]).records).toEqual([]);
    expect(lookup(store)).toMatchObject({ ok: false, hold: { reason: "template_missing" } });
  });

  test("1.4: only the owner saves a template", async () => {
    const { store } = authzStore();
    expect(await save(store, draft(), { actor: "agent" })).toMatchObject({ ok: true, value: { error: "not_owner" } });
    expect(store.snapshot([TEMPLATES_TOPIC]).records).toEqual([]);
  });

  test("1.4: no stored template means hold for the owner, read from the snapshot and in a transaction", async () => {
    const { store } = authzStore();
    expect(lookup(store)).toEqual({
      ok: false,
      hold: {
        reason: "template_missing",
        repoId: REPO,
        taskKind: "change",
        dedupeKey: `template_missing:${REPO}:change`,
      },
    });
    const inTransaction = await commitAs(store, "owner", "probe", (ctx) => ({
      result: templateInTransaction(ctx, REPO, "change").ok,
    }));
    expect(inTransaction).toMatchObject({ ok: true, value: false });
  });

  test("1.4: a stored record that does not decode as a template is a hold, not a guess", async () => {
    const { store } = authzStore();
    await commitAs(store, "owner", "corrupt", () => ({
      records: [
        { op: "insert", kind: TEMPLATE_RECORD_KIND, id: `${REPO}:change`, fields: { scope: "x" }, decider: "owner" },
      ],
    }));
    expect(lookup(store)).toMatchObject({ ok: false, hold: { reason: "template_missing" } });
    expect(await save(store, draft())).toMatchObject({ ok: true, value: { error: "template_invalid" } });
  });
});

describe("task 1.4: concurrent saves", () => {
  test("1.4: two saves of version 1 race: the second gets stale_template and the first wins", async () => {
    const { store } = authzStore();
    await save(store, draft());
    const [first, second] = await Promise.all([
      save(store, draft({ prefixAllowlist: [["pwd"]] }), { expectedVersion: 1 }),
      save(store, draft({ prefixAllowlist: [["ls"], ["pwd"]] }), { expectedVersion: 1 }),
    ]);
    expect(first).toMatchObject({ ok: true, value: { version: 2 } });
    expect(second).toMatchObject({ ok: true, value: { error: "stale_template" } });
    expect(lookup(store)).toMatchObject({ ok: true, template: { version: 2, scope: { prefixAllowlist: [["pwd"]] } } });
  });

  test("1.4: two first saves (expected version 0) race: one creates version 1, the other is stale", async () => {
    const { store } = authzStore();
    const outcomes = await Promise.all([
      save(store, draft(), { expectedVersion: 0 }),
      save(store, draft(), { expectedVersion: 0 }),
    ]);
    expect(outcomes.map((outcome) => (outcome.ok ? outcome.value : null))).toEqual([
      { version: 1 },
      { error: "stale_template" },
    ]);
  });
});

describe("review r8 #2: every saved version stays readable", () => {
  test("r8 #2: after v2, v1 is read back with its own scope and budget; the current version is v2", async () => {
    const { store } = authzStore();
    await save(store, draft());
    await save(
      store,
      { ...draft({ prefixAllowlist: [["pwd"]] }), budget: { ...BUDGET, maxTurns: 7 } },
      { expectedVersion: 1 },
    );
    const snapshot = store.snapshot([TEMPLATES_TOPIC]);
    expect(templateVersionInSnapshot(snapshot, REPO, "change", 1)).toMatchObject({
      version: 1,
      scope: { prefixAllowlist: [["ls"]] },
      budget: { maxTurns: 40 },
    });
    expect(templateVersionInSnapshot(snapshot, REPO, "change", 2)).toMatchObject({
      version: 2,
      scope: { prefixAllowlist: [["pwd"]] },
      budget: { maxTurns: 7 },
    });
    expect(templateVersionInSnapshot(snapshot, REPO, "change", 3)).toBeUndefined();
    expect(lookup(store)).toMatchObject({ ok: true, template: { version: 2 } });
  });
});

/** One expected audit row of a template record (review r9 #2). */
const row = (op: "insert" | "update", version: number, refs: JsonObject) => ({
  actor: "owner",
  decider: "owner",
  from: null,
  to: null,
  reason: null,
  refs: { op, version, refs },
});

describe("review r8 #4: successive saves move the version on and are audited in full", () => {
  test("r8 #4: v1 → v2 → v3 each succeed on the version they read, and the audit rows say what changed", async () => {
    const { store } = authzStore();
    const secret = { credentialId: tid("cred", 1), envName: "TOKEN" };
    const confirmation = { confirmationId: "c3", tier: 3 as const, credentialIds: [tid("cred", 1)] };
    expect(await save(store, draft())).toMatchObject({ ok: true, value: { version: 1 } });
    expect(await save(store, draft({ prefixAllowlist: [["pwd"]] }), { expectedVersion: 1 })).toMatchObject({
      ok: true,
      value: { version: 2 },
    });
    expect(await save(store, draft({ secrets: [secret] }), { expectedVersion: 2, confirmation })).toMatchObject({
      ok: true,
      value: { version: 3 },
    });
    expect(lookup(store)).toMatchObject({
      ok: true,
      template: { version: 3, scope: { secrets: [secret] }, credentialConfirmation: confirmation },
    });
    const identity = { templateId: tid("template", 1), repoId: REPO, taskKind: "change" };
    // Review r9 #2: the exact projection, so an unexpected key (a confirmation on v1) fails.
    const projection = (id: string) =>
      store.auditTrail(TEMPLATE_RECORD_KIND, id).map(({ actor, decider, from, to, reason, refs }) => ({
        actor,
        decider,
        from,
        to,
        reason,
        refs,
      }));
    expect(projection(`${REPO}:change`)).toStrictEqual([
      row("insert", 1, identity),
      row("update", 2, identity),
      row("update", 3, {
        ...identity,
        credentialConfirmation: { confirmationId: "c3", tier: 3, credentialIds: [tid("cred", 1)] },
      }),
    ]);
    expect(projection(`${REPO}:change@v2`)).toStrictEqual([row("insert", 1, identity)]);
    expect(templateVersionInSnapshot(store.snapshot([TEMPLATES_TOPIC]), REPO, "change", 2)).toMatchObject({
      version: 2,
      scope: { prefixAllowlist: [["pwd"]] },
    });
  });
});
