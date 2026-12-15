import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";

export const REPO = "repos.repo";
export const TEMPLATE = "repos.template";

export function declareRepos(registry: Registry) {
  registry.registerMigrations("repos", [
    { version: 1, sql: recordTableSql("repos_repos") + "\n" + recordTableSql("repos_templates") },
  ]);
  registry.registerRecordKind({ kind: REPO, table: "repos_repos", topic: "repos" });
  registry.registerRecordKind({ kind: TEMPLATE, table: "repos_templates", topic: "templates" });
}
