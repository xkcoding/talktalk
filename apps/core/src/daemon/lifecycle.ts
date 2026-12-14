import type { Scheduler } from "@talktalk/protocol";

import { isStoreError } from "../store/errors.ts";
import { OutboxWorker } from "../store/worker.ts";
import { BindError } from "../transport/bind.ts";
import { RegistryError } from "./registry.ts";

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
export class ModuleError extends Error {
  readonly subject: string;

  constructor(name: string, cause: unknown) {
    super(name, { cause });
    this.subject = name;
  }
}

/** A failed start never returns a resource to startCore, so unwind the successful prefix here. */
export async function startModules<M extends { name: string; stop?(): void }>(
  modules: readonly M[],
  start: (module: M) => void | Promise<void>,
  log: (code: string, message?: string) => void,
  stopping: () => boolean = () => false,
): Promise<Resource> {
  const started: M[] = [];
  function close() {
    for (const module of started.toReversed()) {
      try {
        module.stop?.();
      } catch {
        log("close_failed", module.name);
      }
    }
  }
  for (const module of modules) {
    if (stopping()) break;
    try {
      await start(module);
      started.push(module);
    } catch (error) {
      close();
      if (error instanceof RegistryError) throw error;
      throw new ModuleError(module.name, error);
    }
  }
  return { close };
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
  assemble?(): void;
  open(): S;
  start?(store: S, stopping: () => boolean): Resource | Promise<Resource>;
  check?(): void;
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
  let modules: Resource | undefined;
  let stopping = false;
  const isStopping = () => stopping || !!ports.stopRequested?.();
  function close() {
    try {
      worker?.stop();
    } catch {
      ports.log("close_failed");
    }
    // Store.close closes the reader then the last WAL writer (SQLite checkpoints on last close).
    for (const resource of [server, modules, store, instance]) {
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
    phase = "module_graph_invalid";
    ports.assemble?.();
    phase = "store_open_failed";
    store = ports.open();
    if (cancelled()) return 0;
    if (ports.start) {
      phase = "module_start_failed";
      modules = await ports.start(store, isStopping);
      if (cancelled()) return 0;
    }
    phase = "module_executors_invalid";
    ports.check?.();
    phase = "recovery_failed";
    const boot = await ports.recover(store);
    if (cancelled()) return 0;
    phase = "registration_failed";
    worker = ports.register(store, isStopping);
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
    // The base registry rejects a second executor immediately, even during declare/start.
    if (error instanceof RegistryError && error.code !== "invalid_phase") phase = "module_executors_invalid";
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
    const message =
      error instanceof RegistryError ? error.message : error instanceof ModuleError ? error.subject : undefined;
    ports.log(code, message);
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
