import type { Attempt } from "./domain/task-machine.ts";
export function stopEffect(a: Attempt) {
  return {
    type: "dispatch.stop",
    subject: a.taskId,
    serialKey: "attempt:" + a.attemptId,
    dedupeKey: "stop:" + a.attemptId + ":" + a.controlVersion,
    payload: a.laneId,
  };
}
