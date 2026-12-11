import { errorFrom, type SubscriptionId } from "@talktalk/protocol";

import { SnapshotStream, type SnapshotOptions, type SnapshotSink } from "./snapshot.ts";

/** Connection-local generations fence callbacks retained by replaced subscriptions or old sockets. */
export class Subscriptions {
  readonly #base: Omit<SnapshotOptions, "subscriptionId" | "topics" | "sink">;
  readonly #sink: SnapshotSink;
  readonly #active = new Map<SubscriptionId, { readonly stream: SnapshotStream }>();
  #closed = false;

  constructor(base: Omit<SnapshotOptions, "subscriptionId" | "topics" | "sink">, sink: SnapshotSink) {
    this.#base = base;
    this.#sink = sink;
  }

  subscribe(subscriptionId: SubscriptionId, topics: readonly string[]): void {
    if (this.#closed) return;
    this.unsubscribe(subscriptionId);
    if (this.#active.size >= 16) {
      this.#sink.fail({
        type: "error",
        error: errorFrom("unavailable", "resnapshot_required", { details: { resnapshotRequired: true } }),
        fatal: true,
      });
      this.close();
      return;
    }
    const current = () => !this.#closed && this.#active.get(subscriptionId) === generation;
    const stream = new SnapshotStream({
      ...this.#base,
      subscriptionId,
      topics,
      sink: {
        offer: (frame) => current() && this.#sink.offer(frame),
        fail: (frame) => {
          if (current()) {
            this.unsubscribe(subscriptionId);
            this.#sink.fail(frame);
          }
        },
      },
    });
    const generation = { stream };
    this.#active.set(subscriptionId, generation);
    stream.start();
  }

  unsubscribe(subscriptionId: SubscriptionId): void {
    const generation = this.#active.get(subscriptionId);
    this.#active.delete(subscriptionId);
    generation?.stream.close();
  }

  drain(): void {
    for (const { stream } of this.#active.values()) stream.drain();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const { stream } of this.#active.values()) stream.close();
    this.#active.clear();
  }
}
