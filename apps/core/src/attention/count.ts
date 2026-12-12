import type { Row } from "@talktalk/protocol";

import type { Store } from "../store/store.ts";
import { CANDIDATE_KIND, readCandidate } from "./candidate-records.ts";
import { ITEM_KIND, readItem } from "./records.ts";

/** Items and count come from the same committed snapshot, never a separate badge accumulator. */
export function needsYouCount(store: Store) {
  const snapshot = store.snapshot(["attention", "notification_candidates"]);
  const deliveryIssues = snapshot.records
    .filter((row) => row.kind === CANDIDATE_KIND)
    .map(readCandidate)
    .filter((candidate) => candidate.status === "exhausted")
    .map((candidate) => ({
      entity: candidate.entity,
      id: candidate.id,
      result: candidate.result,
      message: "系统通知暂不可用，请在待处理列表查看进展。",
    }));
  const items = snapshot.records
    .filter((row) => row.kind === ITEM_KIND)
    .map(readItem)
    .map((item) => {
      const issue = deliveryIssues.find(
        (entry) => entry.entity === item.subject.entity && entry.id === item.subject.id,
      );
      return issue
        ? Object.assign({}, item, {
            context: Object.assign({}, item.context, { text: `${item.context.text}\n${issue.message}` }),
          })
        : item;
    });
  const value = items.filter((item) => item.state === "open").length;
  const counter: Extract<Row, { entity: "counter" }> = {
    entity: "counter",
    id: "needs_you",
    version: snapshot.seq,
    asOf: snapshot.asOf,
    value,
  };
  return { seq: snapshot.seq, counter, items, deliveryIssues, badge: value > 99 ? "99+" : String(value) };
}

/** C5/C16 can project this view onto the needs-you topic; no event can fall in the subscribe gap. */
export function subscribeNeedsYou(
  store: Store,
  listener: (value: ReturnType<typeof needsYouCount>) => void,
): () => void {
  let cut = Number.POSITIVE_INFINITY;
  const close = store.subscribe(["attention", "notification_candidates"], (event) => {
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
