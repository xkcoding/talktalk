import type { Detector } from "./types.ts";
export const unchecked: Detector = ({ tasks, path }) =>
  [...tasks.pairs.map((p) => p.candidate), ...tasks.added].flatMap((t) =>
    t && !t.checked ? [{ path, line: t.line, taskId: t.id }] : [],
  );
