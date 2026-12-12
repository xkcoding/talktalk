import type { Registry } from "../store/registry.ts";
import type { FieldPatch, Writes } from "../store/types.ts";
import { interrupt } from "./cancel.ts";
import { move, ended } from "./domain/task-machine.ts";
import { current, update, type Current } from "./rows.ts";

export function timeout(t: Current, limit: "maxTurns" | "wallClock", patch: FieldPatch = {}): Writes {
  const a = move(t.a, "failed", "timeout"),
    rule = "rule:dispatch." + limit;
  return {
    ...interrupt(t, a, limit, rule),
    ...update(t, a, rule, { ...patch, requests: [], reviewItemsOpen: 0, endedBy: limit }),
  };
}
export function registerBudget(registry: Registry) {
  registry.registerTimerHandler("dispatch.budget", (ctx, timer) => {
    const t = current(ctx, timer.subject);
    if (
      !t ||
      timer.id !== "budget:" + t.a.attemptId ||
      ended(t.a.state) ||
      ["finalizing", "awaiting_merge"].includes(t.a.state)
    )
      return {};
    return timeout(t, "wallClock");
  });
}
