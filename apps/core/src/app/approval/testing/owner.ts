import type { Decision, RequestKey } from "@talktalk/protocol";

import { readItem } from "../../../attention/records.ts";
import type { Store } from "../../../store/store.ts";
import { answer } from "../answer/handle.ts";
import { entryFor, ask, env } from "./actions.ts";
import { opened } from "./fixture.ts";
export const items = (store: Store) => store.snapshot(["attention"]).records.map(readItem);
export function choose(
  store: Store,
  decision: Decision = "deny",
  key: RequestKey = opened().requestKey,
  actor = "owner",
) {
  const item = items(store).find((i) => "requestKey" in i.origin && i.origin.requestKey === key);
  if (!item) throw Error("missing approval");
  return answer(store, store.ports.ids.id("cmd"), actor, {
    attentionId: item.id,
    answer: { decision, ...(decision === "deny" ? { note: "hold" } : {}) },
  });
}
export function network(store: Store, id = 41, host = "api.example.com") {
  const event = opened(id);
  const entry = entryFor(event, "", {
    request: {
      command: "curl -sS https://" + host + "/health",
      cwd: env.worktree,
      network: { host, protocol: "https" },
    },
    problems: [],
    redacted: false,
  });
  return ask(store, "", event, { ...entry, network: true });
}
