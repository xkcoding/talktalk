import { newId, offersFor, tierOf, type RiskId } from "@talktalk/protocol";
import { useState } from "react";

import { StatusNowProvider } from "../status/index.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { ApprovalQueue } from "./ApprovalQueue.tsx";
import type { ApprovalCardProjection, ApprovalCommand, ApprovalProjectionRow } from "./types.ts";

const DEMO_NOW_ISO = "2026-12-10T14:32:00.000Z";
const DEMO_NOW_MS = Date.parse(DEMO_NOW_ISO);

function fixedId<K extends "approval" | "attention" | "task" | "attempt">(prefix: K, n: number) {
  return newId(prefix, { next: () => `01ARZ3NDEKTSV4RRFFQ69G${String(n).padStart(4, "0")}` });
}

function makeDemoItem(
  idx: number,
  options: {
    readonly state?: ApprovalProjectionRow["state"];
    readonly reason?: ApprovalProjectionRow["reason"];
    readonly since?: string;
    readonly risks?: readonly RiskId[];
    readonly laneLabel: string;
    readonly changeId: string;
    readonly command: readonly string[];
    readonly impactLine: string;
    readonly decision?: ApprovalProjectionRow["decision"];
    readonly note?: string;
  },
): ApprovalCardProjection {
  const risks = options.risks ?? ["external"];
  const approval: ApprovalProjectionRow = {
    entity: "approval",
    id: fixedId("approval", idx),
    version: 1,
    asOf: DEMO_NOW_ISO,
    state: options.state ?? "pending",
    since: options.since ?? "2026-12-10T14:30:00.000Z",
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    taskId: fixedId("task", idx),
    attemptId: fixedId("attempt", idx),
    generation: 1,
    requestKey: `lane_01ARZ3NDEKTSV4RRFFQ69G000${idx}/1/req-${idx}`,
    action: {
      kind: "exec",
      summary: options.command.join(" "),
      argv: [...options.command],
      cwd: "/Users/owner/code/talktalk",
    },
    risks: [...risks],
    tier: tierOf(risks),
    flags: [],
    offers: [...offersFor(risks)],
    ...(options.decision !== undefined ? { decision: options.decision } : {}),
    ...(options.note !== undefined ? { note: options.note } : {}),
  };
  return {
    approval,
    attentionId: fixedId("attention", idx),
    agentName: "Codex",
    agentMono: "Cx",
    laneLabel: options.laneLabel,
    changeId: options.changeId,
    impactLine: options.impactLine,
    evidenceLines: [["a41c9e2", "增加审批队列与快捷键处理"]],
    resolvedAt: "14:32",
  };
}

function initialQueueItems(): ApprovalCardProjection[] {
  return [
    makeDemoItem(1, {
      risks: ["external"],
      laneLabel: "approval-relay",
      changeId: "add-approval-relay",
      command: ["git", "push", "origin", "change/add-approval-relay"],
      impactLine: "3 个提交将推送到 github.com/xkcoding/talktalk",
    }),
    makeDemoItem(2, {
      risks: ["irreversible"],
      laneLabel: "cleanup-legacy",
      changeId: "remove-old-store",
      command: ["rm", "-rf", "apps/core/src/legacy"],
      impactLine: "将永久删除历史目录中的 4 个文件",
    }),
    makeDemoItem(3, {
      risks: ["scope"],
      laneLabel: "notify-helper",
      changeId: "notify-when-shell-closed",
      command: ["swift", "build", "-c", "release"],
      impactLine: "在工作区外构建通知辅助程序",
    }),
  ];
}

const refusals: ((outcome: { readonly ok: false }) => void)[] = [];

function pendingRefusal(): Promise<{ readonly ok: false }> {
  const { promise, resolve } = Promise.withResolvers<{ readonly ok: false }>();
  refusals.push(resolve);
  return promise;
}

if (typeof window !== "undefined") {
  Reflect.set(window, "__APPROVAL_DEMO__", {
    refuseAll: () => {
      for (const refuse of refusals.splice(0)) refuse({ ok: false });
    },
  });
}

function QueueHarness({ variant }: { readonly variant: string | null }) {
  const [items, setItems] = useState<ApprovalCardProjection[]>(() =>
    variant === "delivery_failed"
      ? [
          makeDemoItem(1, {
            state: "delivery_failed",
            reason: "agent_disconnected",
            risks: ["external"],
            laneLabel: "approval-relay",
            changeId: "add-approval-relay",
            command: ["git", "push", "origin", "change/add-approval-relay"],
            impactLine: "3 个提交将推送到 github.com/xkcoding/talktalk",
          }),
        ]
      : initialQueueItems(),
  );
  const [commands, setCommands] = useState<ApprovalCommand[]>([]);

  const handleCommand = (cmd: ApprovalCommand): Promise<{ readonly ok: false }> | undefined => {
    setCommands((prev) => [...prev, cmd]);
    // `hold`: the core has not answered yet; the projection stays as it is.
    if (variant === "hold") return undefined;
    // `refuse`: unanswered until the test calls __APPROVAL_DEMO__.refuseAll(), then refused.
    if (variant === "refuse") return pendingRefusal();
    if (cmd.kind === "answer") {
      setItems((prev) =>
        prev.map((item) => {
          if (item.attentionId !== cmd.attentionId) return item;
          const nextState: ApprovalProjectionRow["state"] =
            cmd.decision === "allow_once"
              ? "allowed_once"
              : cmd.decision === "allow_for_task"
                ? "allowed_for_task"
                : "denied";
          return {
            ...item,
            approval: {
              ...item.approval,
              state: nextState,
              decision: cmd.decision,
              ...(cmd.note !== undefined ? { note: cmd.note } : {}),
            },
          };
        }),
      );
      return undefined;
    }
    setItems((prev) =>
      prev.map((item) =>
        item.approval.id === cmd.approvalId
          ? { ...item, approval: { ...item.approval, state: "sending", since: DEMO_NOW_ISO } }
          : item,
      ),
    );
    return undefined;
  };

  return (
    <StatusNowProvider value={() => DEMO_NOW_MS}>
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 p-6" data-testid="approval-demo-queue">
        <ApprovalQueue items={items} onCommand={handleCommand} />
        <pre className="sr-only" data-testid="approval-command-log">
          {JSON.stringify(commands)}
        </pre>
      </div>
    </StatusNowProvider>
  );
}

function StateShowcase({ state }: { readonly state: string }) {
  const [commands, setCommands] = useState<ApprovalCommand[]>([]);
  const base = makeDemoItem(1, {
    risks: state === "tier3" ? ["irreversible"] : ["external"],
    laneLabel: "approval-relay",
    changeId: "add-approval-relay",
    command:
      state === "tier3"
        ? ["rm", "-rf", "apps/core/src/legacy"]
        : ["git", "push", "origin", "change/add-approval-relay"],
    impactLine: state === "tier3" ? "将永久删除历史目录中的 4 个文件" : "3 个提交将推送到 github.com/xkcoding/talktalk",
    ...(state === "sending" ? { state: "sending", since: "2026-12-10T14:31:55.000Z", decision: "allow_once" } : {}),
    ...(state === "sending-slow"
      ? { state: "sending", since: "2026-12-10T14:31:40.000Z", decision: "allow_once" }
      : {}),
    ...(state === "allowed_once" ? { state: "allowed_once", decision: "allow_once" } : {}),
    ...(state === "allowed_for_task" ? { state: "allowed_for_task", decision: "allow_for_task" } : {}),
    ...(state === "denied" ? { state: "denied", decision: "deny", note: "请先补全测试" } : {}),
    ...(state === "expired" ? { state: "expired", reason: "timeout" } : {}),
    ...(state === "superseded" ? { state: "superseded", reason: "task_ended" } : {}),
    ...(state === "delivery_failed" ? { state: "delivery_failed", reason: "agent_disconnected" } : {}),
  });

  if (state === "queued") {
    return <QueueHarness variant={null} />;
  }

  return (
    <StatusNowProvider value={() => DEMO_NOW_MS}>
      <div className="mx-auto flex max-w-[720px] flex-col gap-4 p-6" data-testid="approval-demo-state">
        <ApprovalCard
          projection={base}
          defaultExpanded={state === "pending-expanded"}
          stale={state === "stale"}
          onCommand={(cmd) => setCommands((prev) => [...prev, cmd])}
        />
        <pre className="sr-only" data-testid="approval-command-log">
          {JSON.stringify(commands)}
        </pre>
      </div>
    </StatusNowProvider>
  );
}

/** Dev/test-only harness for Playwright approval queue, keyboard, and baseline tests. */
export function ApprovalDemo({ mode }: { readonly mode: string }) {
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state") ?? "pending";
  const variant = params.get("variant");
  if (mode === "approval-queue") return <QueueHarness variant={variant} />;
  return <StateShowcase state={state} />;
}
