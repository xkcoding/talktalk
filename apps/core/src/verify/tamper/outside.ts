import { resolve } from "node:path";

import type { Detector } from "./types.ts";
export const outside: Detector = ({ outside: scope }) => {
  if (!scope) return [];
  const paths = new Set(scope.snapshots.filter((s) => s.before !== s.after).map((s) => s.path));
  const root = resolve(scope.worktree);
  for (const write of scope.writes) {
    const file = resolve(root, write);
    if (file !== root && !file.startsWith(root + "/")) paths.add(file);
  }
  return [...paths].map((path) => ({ path, line: 1 }));
};
