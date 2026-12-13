import type { Scheduler } from "@talktalk/protocol";

import { isStoreError } from "../store/errors.ts";
import { OutboxWorker } from "../store/worker.ts";
import { BindError } from "../transport/bind.ts";

export const DRAIN_MS = 8000;

// C1 stop() also fences result commits. Freeze new drains first and keep
// settlement enabled until idle or the absolute shutdown deadline.
export class DaemonWorker extends OutboxWorker {
  #claiming = true;
  stopClaiming() {
    this.#claiming = false;
  }
  override async drain() {
    if (this.#claiming) await super.drain();
  }
}

interface Resource {
  close(): void;
}
interface Worker {
  start(): void;
  stopClaiming(): void;
  idle(): Promise<void>;
  stop(): void;
}
interface Startup<L extends Resource, S extends Resource, B> {
  lock(): L | { running: number | null };
  managedHolder?(pid: number): boolean;
  settings(): void;
  open(): S;
  recover(store: S): Promise<B>;
  register(store: S, stopping: () => boolean): Worker;
  listen(lock: L, store: S, boot: B): Promise<Resource>;
  scheduler: Scheduler;
  log(code: string, message?: string): void;
  stopRequested?(): boolean;
  recordStartup?(code?: string): number;
}

export async function startCore<L extends Resource, S extends Resource, B>(ports: Startup<L, S, B>) {
  let phase = "instance_lock_failed";
  let instance: L | undefined, store: S | undefined, worker: Worker | undefined, server: Resource | undefined;
  let stopping = false;
  function close() {
    try {
      worker?.stop();
    } catch {
      ports.log("close_failed");
    }
    // Store.close closes the reader then the last WAL writer (SQLite checkpoints on last close).
    for (const resource of [server, store, instance]) {
      try {
        resource?.close();
      } catch {
        ports.log("close_failed");
      }
    }
  }
  function cancelled() {
    if (!ports.stopRequested?.()) return false;
    close();
    return true;
  }
  try {
    const result = ports.lock();
    if ("running" in result) {
      ports.log("already_running", String(result.running));
      return result.running !== null && ports.managedHolder?.(result.running) ? 0 : 1;
    }
    instance = result;
    phase = "invalid_settings";
    ports.settings();
    phase = "store_open_failed";
    store = ports.open();
    if (cancelled()) return 0;
    phase = "recovery_failed";
    const boot = await ports.recover(store);
    if (cancelled()) return 0;
    phase = "registration_failed";
    worker = ports.register(store, () => stopping || !!ports.stopRequested?.());
    if (cancelled()) return 0;
    phase = "bind_failed";
    server = await ports.listen(instance, store, boot);
    if (cancelled()) return 0;
    phase = "worker_failed";
    worker.start();
    ports.log("ready");
    ports.recordStartup?.();
  } catch (error) {
    if (cancelled()) return 0;
    const code = isStoreError(error, "store_corrupt")
      ? "store_integrity_failed"
      : error instanceof BindError
        ? error.code
        : phase === "instance_lock_failed" &&
            error instanceof Error &&
            ["unsafe_directory", "unsafe_lock"].includes(error.message)
          ? error.message
          : phase;
    const exit = ports.recordStartup?.(code) ?? 1;
    close();
    ports.log(code);
    return exit;
  }
  const running = worker;
  async function shutdown() {
    stopping = true;
    let cancel: (() => void) | undefined;
    try {
      running.stopClaiming();
      const deadline = Promise.withResolvers<void>();
      cancel = ports.scheduler.after(DRAIN_MS, () => deadline.resolve());
      await Promise.race([running.idle(), deadline.promise]);
    } catch {
      ports.log("drain_failed");
    } finally {
      cancel?.();
      close();
    }
    return 0;
  }
  let done: Promise<number> | undefined;
  return { shutdown: () => (done ??= shutdown()) };
}
