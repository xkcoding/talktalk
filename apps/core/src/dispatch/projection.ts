import { TaskRow, isIdOf, isRequestKey } from "@talktalk/protocol";

import { isRecord } from "../store/record.ts";
import type { Store } from "../store/store.ts";
import type { StateRow } from "../store/types.ts";
import { decodeTask, reconnectMessage } from "./rows.ts";

export function projectLane(row: StateRow) {
  const task = decodeTask(row);
  if (!task) return undefined;
  const { fields, ...state } = row;
  const pending = fields["reconnectPending"] === true;
  const progress = pending ? reconnectMessage : fields["lastProgress"],
    blocked = fields["blockedReport"],
    evidence = fields["evidence"];
  const request = fields["requestKey"],
    question = fields["questionId"];
  const open = fields["reviewItemsOpen"];
  const parsed = TaskRow.decode({
    ...fields,
    ...state,
    reviewItemsOpen: Math.max(typeof open === "number" ? open : 0, Number(!!blocked)) + Number(pending),
    ...(isRecord(evidence) && isIdOf("evidence", evidence["evidenceRef"])
      ? { evidenceId: evidence["evidenceRef"] }
      : {}),
  });
  if (!parsed.ok) throw new Error("Invalid task projection");
  const { taskId, attemptId, generation, laneId } = task.a;
  return {
    ...parsed.value,
    laneId,
    lastProgress: typeof progress === "string" ? progress : null,
    origin: {
      taskId,
      attemptId,
      generation,
      ...(isRequestKey(request) ? { requestKey: request } : {}),
      ...(isIdOf("question", question) ? { questionId: question } : {}),
      ...(isIdOf("call", blocked) ? { callId: blocked } : {}),
    },
  };
}
type Lane = NonNullable<ReturnType<typeof projectLane>>;
export function publishLanes(store: Store, publish: (lane: Lane, seq: number) => void) {
  return store.subscribe(["tasks"], (event) => {
    if (event.kind !== "row") return;
    const lane = projectLane(event.row);
    if (lane) publish(lane, event.seq);
  });
}
