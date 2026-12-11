// Request/response correlation for the core endpoint: a waiter per key, settled by the lane host's
// reply, resolved with `undefined` when the connection closes or the optional bound elapses.
import type { Scheduler } from "../../kernel/ports.ts";
import type { FramePort } from "../frames.ts";

export class Pending<K, V> {
  readonly #waiters = new Map<K, ((value: V | undefined) => void)[]>();

  wait(
    key: K,
    port: FramePort,
    bound?: { readonly scheduler: Scheduler; readonly ms: number },
  ): Promise<V | undefined> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value: V | undefined) => {
        if (done) return;
        done = true;
        cancel?.();
        const list = (this.#waiters.get(key) ?? []).filter((waiter) => waiter !== finish);
        if (list.length === 0) this.#waiters.delete(key);
        else this.#waiters.set(key, list);
        resolve(value);
      };
      const cancel = bound?.scheduler.after(bound.ms, () => finish(undefined));
      this.#waiters.set(key, [...(this.#waiters.get(key) ?? []), finish]);
      port.onClose(() => finish(undefined));
    });
  }

  settle(key: K, value: V): void {
    for (const waiter of this.#waiters.get(key) ?? []) waiter(value);
  }
}
