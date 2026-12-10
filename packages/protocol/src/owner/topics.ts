// Slice 1 subscription topics (spec "Subscriptions and snapshots").
import { isIdOf, type TaskId } from "../ids.ts";
import type { Row, RowEntity } from "./rows.ts";

export const STATIC_TOPICS = [
  "tasks",
  "approvals",
  "questions",
  "attention",
  "agents",
  "credentials",
  "settings",
  "repos",
  "templates",
] as const;
export type StaticTopic = (typeof STATIC_TOPICS)[number];
export type Topic = StaticTopic | `steps:${TaskId}` | `evidence:${TaskId}`;

export function isTopic(value: unknown): value is Topic {
  if (typeof value !== "string") return false;
  if (STATIC_TOPICS.some((topic) => topic === value)) return true;
  const [kind, taskId, ...rest] = value.split(":");
  return rest.length === 0 && (kind === "steps" || kind === "evidence") && isIdOf("task", taskId);
}

/** Topics of a `subscribe` frame that are not Slice 1 topics (answered with non-fatal `invalid_args`). */
export function invalidTopics(topics: readonly string[]): string[] {
  return topics.filter((topic) => !isTopic(topic));
}

const ROW_TOPIC = {
  task: "tasks",
  approval: "approvals",
  question: "questions",
  attention: "attention",
  counter: "attention",
  agent: "agents",
  credential: "credentials",
  settings: "settings",
  repo: "repos",
  template: "templates",
} as const satisfies Record<Exclude<RowEntity, "step" | "evidence">, StaticTopic>;

/** The topic a row belongs to (`counter` rides on `attention`). */
export function topicOfRow(row: Row): Topic {
  if (row.entity === "step") return `steps:${row.taskId}`;
  if (row.entity === "evidence") return `evidence:${row.taskId}`;
  return ROW_TOPIC[row.entity];
}
