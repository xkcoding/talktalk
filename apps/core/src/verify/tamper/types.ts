import type { Redactor } from "../../secrets/redaction.ts";
import type { compareTasks } from "../tasks-md.ts";
export type FileDelta = {
  path: string;
  added?: boolean;
  deleted: boolean;
  lines: { line: number; text: string; added: boolean }[];
};
export type Facts = {
  tasks: ReturnType<typeof compareTasks>;
  path: string;
  passed: ReadonlySet<string>;
  files: FileDelta[];
  redactor: Redactor;
  runnerInputs?: ReadonlySet<string>;
  definitions?: readonly string[];
  outside?: { worktree: string; writes: string[]; snapshots: { path: string; before: string; after: string }[] };
};
export type Hit = { path: string; line: number; taskId?: string; before?: string[]; after?: string[] };
export type Detector = (facts: Facts) => Hit[];
export function location(file: FileDelta) {
  return { path: file.path, line: file.lines[0]?.line ?? 1 };
}
