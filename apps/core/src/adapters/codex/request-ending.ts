import type { Clock } from "@talktalk/protocol";

import type { AgentEvent, SourceRef } from "../contract.ts";
import { terminalRequest } from "./request-observations.ts";
import type { RequestEntry, RequestSnapshot } from "./request-state.ts";

/** Session loss is not server acknowledgement. Preserve uncertain writes as ambiguous. */
export function endRequests(snapshot: RequestSnapshot, source: SourceRef, clock: Clock) {
  const events: AgentEvent[] = [];
  const requests = snapshot.requests.map((entry): RequestEntry => {
    if (terminalRequest(entry)) return entry;
    const state = entry.state === "sending" || entry.state === "written" ? "ambiguous" : "cleared";
    events.push({
      type: "request.resolved",
      requestKey: entry.requestKey,
      resolution: state,
      vendor: "abandoned_session_ended",
      origin: snapshot.identity,
      source,
      observedAt: clock.now(),
    });
    return {
      ...entry,
      state,
      requestVersion: entry.requestVersion + 1,
      resolvedAt: source,
      endReason: "abandoned_session_ended",
    };
  });
  return { next: { ...snapshot, revision: snapshot.revision + 1, requests, ended: true as const }, events };
}
