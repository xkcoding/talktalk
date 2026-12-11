import type { Row } from "@talktalk/protocol";

import type { Store } from "../store/store.ts";
import { ITEM_KIND, readItem } from "./records.ts";

/** Items and count come from the same committed snapshot, never a separate badge accumulator. */
export function needsYouCount(store: Store) {
  const snapshot = store.snapshot(["attention"]);
  const items = snapshot.records.filter((row) => row.kind === ITEM_KIND).map(readItem);
  const value = items.filter((item) => item.state === "open").length;
  const counter: Extract<Row, { entity: "counter" }> = {
    entity: "counter",
    id: "needs_you",
    version: snapshot.seq,
    asOf: snapshot.asOf,
    value,
  };
  return { seq: snapshot.seq, counter, items, badge: value > 99 ? "99+" : String(value) };
}

/** C5/C16 can project this view onto the needs-you topic; no event can fall in the subscribe gap. */
export function subscribeNeedsYou(
  store: Store,
  listener: (value: ReturnType<typeof needsYouCount>) => void,
): () => void {
  let cut = Number.POSITIVE_INFINITY;
  const close = store.subscribe(["attention"], (event) => {
    if (event.seq <= cut) return;
    const value = needsYouCount(store);
    cut = value.seq;
    listener(value);
  });
  const initial = needsYouCount(store);
  cut = initial.seq;
  listener(initial);
  return close;
}
