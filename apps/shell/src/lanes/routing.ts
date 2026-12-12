import type { AttentionId, AttentionRow, CredentialId, EntityId, Infer, TaskId } from "@talktalk/protocol";
import { useEffect } from "react";

import type { VisibleSubjectsRegistry } from "../app/visible-subjects.ts";

export type AttentionProjectionRow = Infer<typeof AttentionRow>;

export type WorkSurfaceRoute =
  | {
      readonly surface: "lane-detail";
      readonly taskId: TaskId;
      readonly focusAttentionId: AttentionId;
      readonly focusKind: "approval" | "question";
      readonly superseded: boolean;
    }
  | {
      readonly surface: "review";
      readonly taskId: TaskId;
      readonly focusAttentionId: AttentionId;
      readonly superseded: boolean;
    }
  | {
      readonly surface: "merge";
      readonly taskId: TaskId;
      readonly focusAttentionId: AttentionId;
      readonly superseded: boolean;
    }
  | {
      readonly surface: "outcome-unknown";
      readonly taskId: TaskId;
      readonly focusAttentionId: AttentionId;
      readonly superseded: boolean;
    }
  | {
      readonly surface: "settings-credentials";
      readonly credentialId: CredentialId;
      readonly focusAttentionId: AttentionId;
      readonly superseded: boolean;
    }
  | {
      readonly surface: "needs-you";
      readonly focusAttentionId: AttentionId;
      readonly superseded: boolean;
    };

export const SLICE1_ATTENTION_KINDS = [
  "approval",
  "question",
  "review",
  "merge",
  "unknown_outcome",
  "blocked",
  "credential",
] as const;

/**
 * Pure router from an attention item (in-app or activated from a macOS notification) to its
 * owning surface. Preserves origin and marks `superseded: true` when already resolved so the
 * owner never lands on a blank view.
 */
export function routeFor(item: AttentionProjectionRow): WorkSurfaceRoute {
  const superseded = item.state === "superseded";

  if ("credentialId" in item.origin) {
    return {
      surface: "settings-credentials",
      credentialId: item.origin.credentialId,
      focusAttentionId: item.id,
      superseded,
    };
  }

  const taskId = item.origin.taskId;
  switch (item.kind) {
    case "approval":
      return {
        surface: "lane-detail",
        taskId,
        focusAttentionId: item.id,
        focusKind: "approval",
        superseded,
      };
    case "question":
    case "blocked":
      return {
        surface: "lane-detail",
        taskId,
        focusAttentionId: item.id,
        focusKind: "question",
        superseded,
      };
    case "review":
      return {
        surface: "review",
        taskId,
        focusAttentionId: item.id,
        superseded,
      };
    case "merge":
      return {
        surface: "merge",
        taskId,
        focusAttentionId: item.id,
        superseded,
      };
    case "unknown_outcome":
      return {
        surface: "outcome-unknown",
        taskId,
        focusAttentionId: item.id,
        superseded,
      };
    case "credential":
    case "source":
    default:
      return {
        surface: "needs-you",
        focusAttentionId: item.id,
        superseded,
      };
  }
}

export interface VisibleSubjectEntry {
  readonly entity: EntityId;
  readonly id: string;
}

/** Extract visible subjects for C4's `registerVisibleItems` so core suppresses redundant notifications. */
export function visibleSubjectsForAttention(
  items: readonly Pick<AttentionProjectionRow, "subject" | "origin">[],
): readonly VisibleSubjectEntry[] {
  const out: VisibleSubjectEntry[] = [];
  for (const item of items) {
    out.push({ entity: item.subject.entity, id: item.subject.id });
    if ("taskId" in item.origin) {
      out.push({ entity: "task", id: item.origin.taskId });
    } else {
      out.push({ entity: "credential", id: item.origin.credentialId });
    }
  }
  return out;
}

/** Register subjects currently shown on screen with C4's `VisibleSubjectsRegistry`. */
export function useRegisterVisibleSubjects(
  registry: VisibleSubjectsRegistry | undefined,
  subjects: readonly VisibleSubjectEntry[],
): void {
  useEffect(() => {
    if (registry === undefined || subjects.length === 0) return undefined;
    return registry.registerVisibleItems(subjects);
  }, [registry, subjects]);
}

/** Sort priority of attention kinds: approvals -> questions/blocked -> review -> merge -> unknown -> credential. */
export function attentionKindRank(kind: AttentionProjectionRow["kind"]): number {
  switch (kind) {
    case "approval":
      return 0;
    case "question":
    case "blocked":
      return 1;
    case "review":
      return 2;
    case "merge":
      return 3;
    case "unknown_outcome":
      return 4;
    case "credential":
      return 5;
    case "source":
    default:
      return 6;
  }
}
