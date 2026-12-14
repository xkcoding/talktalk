import fs from "node:fs";
import path from "node:path";

import { errorFrom, isPlainObject, type CoreFrame } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { Store } from "../store/store.ts";
import { CommandReceipts } from "../transport/receipts.ts";
import { readSettings, savedSettings, validate, writeSettings } from "./settings.ts";

const kind = "daemon.settings",
  topic = "internal.daemon.settings",
  id = "environment";

export function declareSettings(registry: Registry) {
  registry.registerMigrations("daemon", [{ version: 1, sql: recordTableSql("daemon_settings") }]);
  registry.registerRecordKind({ kind, table: "daemon_settings", topic });
}

// Keep a recoverable intention in the receipt transaction. Materializing
// the latest complete image is idempotent even across a crash before rename.
export function settingsCommands(
  root: string,
  store: Store,
  safe: (value: unknown) => boolean,
  stopping: () => boolean,
) {
  function revision() {
    const value = savedSettings(root);
    const file = fs.statSync(path.join(root, "settings.json"), { bigint: true });
    return [file.dev, file.ino, file.mtimeNs, Bun.hash(JSON.stringify(value))].join("/");
  }
  function sync() {
    const fields = store.snapshot([topic]).records.find((r) => r.kind === kind)?.fields;
    const image = fields?.["image"];
    // Replay a crash between receipt commit and rename only against the
    // exact prior file. A manually repaired file takes precedence.
    if (typeof image === "string" && fields?.["prior"] === revision()) writeSettings(root, JSON.parse(image));
  }
  try {
    sync();
  } catch {
    // The saved file was validated before recovery. A stale intent must
    // never prevent the owner from sending a replacement.
  }
  class Commands extends CommandReceipts {
    override async run(...args: Parameters<CommandReceipts["run"]>): Promise<CoreFrame> {
      const [, commandId, command] = args;
      if (stopping()) return { type: "result", commandId, ok: false, error: errorFrom("unavailable", "shutting down") };
      const result = await super.run(...args);
      if (command.name === "settings.update" && result.type === "result" && result.ok) {
        try {
          sync();
        } catch {
          return { type: "result", commandId, ok: false, error: errorFrom("unavailable", "settings write failed") };
        }
      }
      return result;
    }
  }
  const commands = new Commands(store, safe);
  commands.register("settings.update", (ctx) => {
    const args = ctx.command.args;
    const patch = isPlainObject(args) ? args["patch"] : undefined;
    if (!isPlainObject(patch)) return { reject: failure("invalid_args", "settings") };
    const current = ctx.record(kind, id);
    try {
      const prior = revision();
      const base = readSettings(root);
      const image = JSON.stringify(validate({ ...base, ...patch }));
      const row = { kind, id, fields: { image, prior }, decider: "owner" };
      return {
        result: {},
        records: [current ? { op: "update", ...row, expectedVersion: current.version } : { op: "insert", ...row }],
      };
    } catch (error) {
      return {
        reject: failure(
          "invalid_args",
          error instanceof Error && "code" in error && error.code === "invalid_args" ? error.message : "settings",
        ),
      };
    }
  });
  return commands;
}
