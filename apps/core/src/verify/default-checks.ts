import { lstatSync } from "node:fs";
import { join } from "node:path";

import { errorFrom } from "@talktalk/protocol";

import { readRegular } from "../dispatch/regular-file.ts";
import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { Handler, JsonObject, RecordRow } from "../store/types.ts";
import { commandPolicy, type CheckPolicy } from "./policy.ts";

const kind = "verify.defaults";
export const definitionFiles = [
  "package.json",
  "Makefile",
  "Cargo.toml",
  "go.mod",
  "openspec/config.yaml",
  "openspec/config.yml",
];
export function registerDefaults(registry: Registry) {
  registry.registerMigrations("verify", [{ version: 1, sql: recordTableSql("verify_defaults") }]);
  registry.registerRecordKind({ kind, table: "verify_defaults", topic: "verification" });
}
type Check = { command: string; source: string };
export function detectDefaults(root: string) {
  const detected: Check[] = [];
  for (const source of [...definitionFiles.slice(0, 4), "openspec"]) {
    const path = join(root, source);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (source === "openspec") {
      if (stat.isDirectory()) detected.push({ command: "openspec validate <id> --strict", source: "openspec/" });
      continue;
    }
    if (!stat.isFile()) continue;
    const add = (command: string) => detected.push({ command, source });
    if (source === "package.json") {
      const pkg: unknown = JSON.parse(readRegular(path, stat).toString());
      if (pkg && typeof pkg === "object" && "scripts" in pkg && pkg.scripts && typeof pkg.scripts === "object") {
        for (const name of ["check", "check:fast", "test", "lint", "typecheck"]) {
          if (typeof Reflect.get(pkg.scripts, name) === "string") add("bun run " + name);
        }
      }
    } else if (source === "Makefile") {
      const make = readRegular(path, stat).toString();
      for (const name of ["test", "check"])
        if (new RegExp("^" + name + "[ \\t]*:(?!=)", "m").test(make)) add("make " + name);
    } else add(source === "Cargo.toml" ? "cargo test" : "go test ./...");
  }
  return detected;
}

export function confirmDefaults(repo: string, checks: Check[]): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return { reject: errorFrom("not_permitted", "Owner confirmation required") };
    const previous = ctx.record(kind, repo);
    const data = { kind, id: repo, fields: { checks }, decider: "owner" };
    return {
      result: {},
      records: [previous ? { ...data, op: "update", expectedVersion: previous.version } : { ...data, op: "insert" }],
    };
  };
}

export function defaultsFor(
  records: readonly RecordRow[],
  repo: string,
  change: string | undefined,
  detected: Check[],
  policy: CheckPolicy = {},
) {
  const saved = records.find((r) => r.kind === kind && r.id === repo);
  const checks: Check[] = [];
  if (!saved) checks.push(...detected);
  else {
    const values = saved.fields["checks"];
    if (!Array.isArray(values)) throw Error("Invalid check list");
    for (const x of values) {
      if (
        !x ||
        typeof x !== "object" ||
        Array.isArray(x) ||
        typeof x["command"] !== "string" ||
        typeof x["source"] !== "string"
      )
        throw Error("Invalid check");
      checks.push({ command: x["command"], source: x["source"] });
    }
  }
  if (change && !/^[a-z0-9][a-z0-9-]*$/.test(change)) throw Error("Invalid change id");
  const commands = new Map<string, string>();
  for (const check of checks) {
    if (!change && check.command.includes("<id>")) continue;
    commands.set(check.command.replaceAll("<id>", change ?? ""), check.source);
  }
  return {
    defaultChecks: saved ? ("confirmed" as const) : ("unconfirmed" as const),
    none: commands.size === 0,
    checks: [...commands].map(([command, source]) => Object.assign(commandPolicy(command, policy), { source })),
  };
}
