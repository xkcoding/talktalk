import type { Registry } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { CommandReceipts } from "../transport/receipts.ts";

export interface CoreModule {
  /** Declare migrations and recovery hooks before opening SQLite. */
  declare?(registry: Registry): void;
  /** Attach runtime handlers only after recovery. */
  register(context: { store: Store; commands: CommandReceipts; childEnv(): Record<string, string> }): void;
}
