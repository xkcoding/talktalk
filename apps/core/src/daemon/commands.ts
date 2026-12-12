import { errorFrom, isPlainObject, type CoreFrame } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { Store } from "../store/store.ts";
import { CommandReceipts } from "../transport/receipts.ts";
import { readSettings, validate, writeSettings } from "./settings.ts";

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
  function sync() {
    const image = store.snapshot([topic]).records.find((r) => r.kind === kind)?.fields["image"];
    if (typeof image === "string" && JSON.stringify(readSettings(root)) !== image)
      writeSettings(root, JSON.parse(image));
  }
  sync();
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
    const previous = current?.fields["image"];
    const base = typeof previous === "string" ? validate(JSON.parse(previous)) : readSettings(root);
    try {
      const image = JSON.stringify(validate({ ...base, ...patch }));
      const row = { kind, id, fields: { image }, decider: "owner" };
      return {
        result: {},
        records: [current ? { op: "update", ...row, expectedVersion: current.version } : { op: "insert", ...row }],
      };
    } catch (error) {
      return { reject: failure("invalid_args", error instanceof Error ? error.message : "settings") };
    }
  });
  return commands;
}
