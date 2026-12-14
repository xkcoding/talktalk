import type { Detector } from "./types.ts";
export const ticked: Detector = ({ tasks, path, passed }) =>
  tasks.pairs
    .flatMap(({ base, candidate }) =>
      candidate?.checked && !passed.has(base.id) ? [{ path, line: candidate.line, taskId: base.id }] : [],
    )
    .concat(tasks.added.filter((t) => t.checked).map((t) => ({ path, line: t.line, taskId: t.id })));
