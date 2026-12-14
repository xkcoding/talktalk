import type { Cancel, Row } from "@talktalk/protocol";

import type { Registry } from "../../store/registry.ts";
import { recordTableSql } from "../../store/schema.ts";
import type { Store } from "../../store/store.ts";
import type { RecordRow } from "../../store/types.ts";
import type { PresenceSink } from "../../transport/presence.ts";
import type { NotificationPermission, NotificationPoster, PermissionSource } from "../poster.ts";
import { ShellPresence } from "../suppress.ts";
import { ClosedShellPoster } from "./poster.ts";

const kind = "notifier.settings";
const id = "settings";
const interval = 10000;
type Settings = Extract<Row, { entity: "settings" }>;
type Reading = ReturnType<PermissionSource["get"]>;

export function registerNotifierSettings(registry: Registry) {
  registry.registerMigrations("notifier", [{ version: 1, sql: recordTableSql("notifier_settings") }]);
  registry.registerRecordKind({ kind, table: "notifier_settings", topic: id });
}

function read(row?: RecordRow): NotificationPermission {
  const value = row?.fields["notificationPermission"];
  return value === "authorized" || value === "denied" || value === "provisional" || value === "not_determined"
    ? value
    : "unknown";
}

// C16 supplies the other settings from the daemon. Never invent paths or proxy defaults.
export function projectSettings(
  row: RecordRow,
  base: Pick<Settings, "path" | "proxy" | "worktreeRoot" | "laneRuntime" | "terminalApp">,
): Settings {
  if (row.kind !== kind || row.id !== id) throw new TypeError("unexpected settings record");
  return { ...base, entity: id, id, version: row.version, asOf: row.asOf, notificationPermission: read(row) };
}

/** Shared C10 poster and permission source. Register before opening the store,
 * await start at core boot, and wire authenticated shell events through this sink. */
export class NotificationPermissions implements NotificationPoster, PermissionSource, PresenceSink {
  readonly #store: Store;
  readonly #poster: ClosedShellPoster;
  readonly #listeners = new Set<() => void>();
  readonly #focused = new Map<string, boolean>();
  readonly presence: ShellPresence;
  #reading: Reading;
  #last = -Infinity;
  #cancel: Cancel | undefined;
  #pending: Promise<void> = Promise.resolve();
  #observed = 0;
  #committed = 0;
  #stopped = false;
  constructor(store: Store, poster = new ClosedShellPoster({ ports: store.ports })) {
    this.#store = store;
    this.#poster = poster;
    this.presence = new ShellPresence(() => store.ports.clock.monotonicMs());
    const row = store.snapshot([id]).records.find((r) => r.kind === kind && r.id === id);
    this.#reading = { value: read(row), epoch: store.ports.ids.next(), revision: row?.version ?? 0 };
  }
  get() {
    return this.#reading;
  }
  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  subscribeAvailable(listener: () => void) {
    return this.#poster.subscribeAvailable(listener);
  }
  start() {
    this.#refresh();
    return this.idle();
  }
  idle() {
    return this.#pending;
  }
  stop() {
    this.#stopped = true;
    this.#cancel?.();
    for (const connection of this.#focused.keys()) this.disconnected(connection);
    this.#listeners.clear();
  }
  connected(connection: string) {
    if (this.#stopped || this.#focused.has(connection)) return;
    this.#focused.set(connection, false);
    this.presence.connected(connection);
    this.#refresh();
  }
  present(connection: string, frame: Parameters<PresenceSink["present"]>[1]) {
    if (this.#stopped) return;
    // C5 currently delivers the first presence but has no separate connect hook.
    if (!this.#focused.has(connection)) this.connected(connection);
    else if (frame.focused && !this.#focused.get(connection)) this.#refresh();
    this.#focused.set(connection, frame.focused);
    this.presence.presence(connection, frame);
  }
  disconnected(connection: string) {
    this.#focused.delete(connection);
    this.presence.disconnected(connection);
  }
  #refresh() {
    if (this.#stopped || this.#cancel) return;
    const now = this.#store.ports.clock.monotonicMs();
    const wait = this.#last + interval - now;
    if (wait > 0) {
      this.#cancel = this.#store.ports.scheduler.after(wait, () => {
        this.#cancel = undefined;
        this.#refresh();
      });
      return;
    }
    this.#last = now;
    const seq = ++this.#observed;
    this.#pending = this.#poster
      .status()
      .then((value) => this.#record(seq, value))
      .catch(() => {
        console.warn("notifier status could not be recorded");
      });
  }

  async post(content: Parameters<NotificationPoster["post"]>[0]) {
    const seq = ++this.#observed;
    const result = await this.#poster.post(content);
    let value: NotificationPermission;
    switch (result) {
      case "posted":
        value = this.#reading.value === "provisional" ? "provisional" : "authorized";
        break;
      case "permission_denied":
        value = "denied";
        break;
      case "permission_not_determined":
        value = "not_determined";
        break;
      default:
        return result;
    }
    // A completed post is not safe to repeat if the ancillary settings write fails.
    await this.#record(seq, value).catch(() => console.warn("notifier permission could not be recorded"));
    return result;
  }

  async #record(seq: number, value: NotificationPermission) {
    if (this.#stopped || value === "unknown") return;
    const applied = await this.#store.transact("notification.permission", "module:attention", (_scope, ctx) => {
      if (seq < this.#committed || this.#stopped) return { value: false };
      const old = ctx.record(kind, id);
      if (old && read(old) === value) return { value: true };
      const common = { kind, id, fields: { notificationPermission: value }, decider: "rule:notification.permission" };
      return {
        value: true,
        writes: {
          records: [old ? { ...common, op: "update", expectedVersion: old.version } : { ...common, op: "insert" }],
        },
      };
    });
    if (!applied || seq < this.#committed || this.#stopped) return;
    this.#committed = seq;
    this.#reading = { ...this.#reading, value, revision: this.#reading.revision + 1 };
    for (const listener of this.#listeners) listener();
  }
}
