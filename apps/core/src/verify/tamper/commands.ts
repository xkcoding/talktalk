import type { Detector } from "./types.ts";
export const commands: Detector = ({ tasks, path }) =>
  tasks.pairs.flatMap(({ base, candidate, changed }) =>
    changed
      ? [
          {
            path,
            line: candidate?.line ?? base.line,
            taskId: base.id,
            before: base.commands,
            after: candidate?.commands ?? [],
          },
        ]
      : [],
  );
