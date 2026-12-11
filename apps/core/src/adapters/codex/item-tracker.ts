import { isPlainObject } from "@talktalk/protocol";

import { refuse, type OpResult } from "../contract.ts";
import { completedItem, wireId, type EventBody, type Redact } from "./content-events.ts";
export interface ItemCheckpoint {
  readonly open: readonly { readonly itemId: string; readonly turnId: string; readonly kind: string }[];
  readonly completed: readonly string[];
  readonly interrupted?: ItemCheckpoint["open"];
}
export class ItemTracker {
  readonly #open = new Map<string, { turnId: string; kind: string }>();
  readonly #interrupted = new Map<string, { turnId: string; kind: string }>();
  readonly #completed = new Set<string>();
  get size(): number {
    return this.#open.size;
  }
  ids(): string[] {
    return [...this.#open.keys()];
  }
  commandsRunning(): boolean {
    return [...this.#open.values(), ...this.#interrupted.values()].some((item) => item.kind === "commandExecution");
  }
  interrupt(turnId: string): void {
    for (const [itemId, item] of this.#open) {
      if (item.turnId !== turnId) continue;
      this.#open.delete(itemId);
      // Terminal by turn interruption, not an item/completed observation.
      this.#interrupted.set(itemId, item);
    }
  }
  commandsReaped(): void {
    this.#interrupted.clear();
  }
  checkpoint(): ItemCheckpoint {
    return {
      open: [...this.#open].map(([itemId, item]) => Object.assign({ itemId }, item)),
      completed: [...this.#completed],
      interrupted: [...this.#interrupted].map(([itemId, item]) => Object.assign({ itemId }, item)),
    };
  }
  restore(checkpoint: ItemCheckpoint): boolean {
    if (
      checkpoint.open.length > 4096 ||
      (checkpoint.interrupted?.length ?? 0) > 4096 ||
      checkpoint.completed.length > 100_000 ||
      new Set(checkpoint.open.map((item) => item.itemId)).size !== checkpoint.open.length ||
      [...checkpoint.open, ...(checkpoint.interrupted ?? [])].some(
        (item) => !wireId(item.itemId) || !wireId(item.turnId) || !wireId(item.kind),
      )
    )
      return false;
    for (const item of checkpoint.open) this.#open.set(item.itemId, { turnId: item.turnId, kind: item.kind });
    for (const item of checkpoint.interrupted ?? [])
      this.#interrupted.set(item.itemId, { turnId: item.turnId, kind: item.kind });
    for (const key of checkpoint.completed) this.#completed.add(key);
    return true;
  }
  observe(
    method: string,
    item: unknown,
    turnId: string,
    turnCompleted: boolean,
    redact: Redact,
  ): OpResult<readonly EventBody[]> {
    if (!isPlainObject(item) || !wireId(item["id"]) || typeof item["type"] !== "string")
      return refuse("protocol_error", "item_shape_invalid");
    const key = JSON.stringify([turnId, item["id"]]);
    if (this.#completed.has(key)) return { ok: true, value: [] };
    const previous = this.#open.get(item["id"]) ?? this.#interrupted.get(item["id"]);
    if (previous !== undefined && (previous.turnId !== turnId || previous.kind !== item["type"]))
      return refuse("protocol_error", "item_identity_mismatch");
    if (method === "item/started") {
      if (previous !== undefined) return { ok: true, value: [] };
      if (turnCompleted || this.#open.size >= 4096) return refuse("protocol_error", "unexpected_item_start");
      this.#open.set(item["id"], { turnId, kind: item["type"] });
      return { ok: true, value: [{ type: "item.started", itemId: item["id"], turnId, kind: item["type"] }] };
    }
    const events = completedItem(item, turnId, redact);
    if (events === undefined || this.#completed.size >= 100_000)
      return refuse("protocol_error", "item_completion_invalid");
    this.#open.delete(item["id"]);
    this.#interrupted.delete(item["id"]);
    this.#completed.add(key);
    return { ok: true, value: events };
  }
}
