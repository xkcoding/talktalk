// Request/response correlation for the core endpoint: waiters per connection and key, settled by its
// reply, resolved with `undefined` when the connection closes or the optional bound elapses.
import type { Scheduler } from "../../kernel/ports.ts";
import type { FramePort } from "../frames.ts";

type Waiter<V> = (value: V | undefined) => void;

export class Pending<K, V> {
  readonly #waiters = new WeakMap<FramePort, Map<K, Waiter<V>[]>>();

  wait(
    key: K,
    port: FramePort,
    bound?: { readonly scheduler: Scheduler; readonly ms: number },
  ): Promise<V | undefined> {
    const waiters = this.#waiters.get(port) ?? new Map<K, Waiter<V>[]>();
    this.#waiters.set(port, waiters);
    return new Promise((resolve) => {
      let done = false;
      const finish = (value: V | undefined) => {
        if (done) return;
        done = true;
        cancel?.();
        const list = (waiters.get(key) ?? []).filter((waiter) => waiter !== finish);
        if (list.length === 0) waiters.delete(key);
        else waiters.set(key, list);
        resolve(value);
      };
      const cancel = bound?.scheduler.after(bound.ms, () => finish(undefined));
      waiters.set(key, [...(waiters.get(key) ?? []), finish]);
      port.onClose(() => finish(undefined));
    });
  }

  settle(port: FramePort, key: K, value: V): void {
    for (const waiter of this.#waiters.get(port)?.get(key) ?? []) waiter(value);
  }
}
