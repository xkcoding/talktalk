import { expect, test } from "bun:test";

import { toTimestamp } from "@talktalk/protocol";

import { template, tid } from "../authz/testing/builders.ts";
import { Registry } from "../store/registry.ts";
import { projection } from "./projection.ts";
import { declareRepos } from "./records.ts";

const base = { id: tid("repo", 1), asOf: toTimestamp(0), version: 5 };
const detected = [{ id: "check", argv: ["bun", "test"], source: "detected", sideEffects: "none" }] as const;
const fields = { path: "/project", label: "project", detected, confirmed: null, changes: null };
const repo = { ...base, kind: "repos.repo", fields };
test("repo rows use confirmed checks even when empty and omit unknown changes", () => {
  const common = { ...base, entity: "repo", path: fields.path, label: fields.label } as const;
  expect(projection.row(repo)).toEqual([{ ...common, defaultChecks: detected, checksConfirmed: false }]);
  const changes = { ids: ["fix"], commitSha: "a".repeat(40), truncated: false };
  expect(projection.row({ ...repo, fields: { ...fields, confirmed: [], changes } })).toEqual([
    { ...common, defaultChecks: [], checksConfirmed: true, changes },
  ]);
  expect(projection.row({ ...repo, fields: { ...fields, path: "relative" } })).toEqual([]);
  expect(projection.row({ ...repo, kind: "other.row" })).toEqual([]);
  expect(projection.deleted("other.row", base.id, 6)).toEqual([]);
});
test("template uses its domain version and only wire fields", () => {
  const { id, repoId, taskKind, scope, budget } = template();
  const [row] = projection.row({
    ...base,
    id,
    kind: "repos.template",
    fields: { templateVersion: 2, repoId, taskKind, scope: { ...scope }, budget: { ...budget } },
  });
  expect(row).toMatchObject({ entity: "template", version: 2, id, repoId, taskKind, budget });
  expect(row).not.toHaveProperty("scope.tools");
});
test.each(["repo", "template"] as const)("registers and deletes %s", (entity) => {
  const registry = new Registry();
  declareRepos(registry);
  const kind = "repos." + entity,
    id = tid(entity, 1);
  expect(registry.recordKind(kind)).toEqual({ kind, table: "repos_" + entity + "s", topic: entity + "s" });
  expect(projection.deleted(kind, id, 3)).toEqual([{ entity, id, row: null, rowVersion: 3, op: "delete" }]);
});
