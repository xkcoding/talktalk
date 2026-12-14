import { denialCount, type Verdict } from "./classify.ts";
import type { defaultsFor } from "./default-checks.ts";
import { commandPolicy, type CheckPolicy } from "./policy.ts";
import { denialNotices } from "./runner.ts";
import type { Flag } from "./tamper.ts";
import { compareTasks } from "./tasks-md.ts";

export function planChecks(
  base: string,
  candidate: string,
  defaults: ReturnType<typeof defaultsFor>,
  policy: CheckPolicy = {},
) {
  const tasks = compareTasks(base, candidate);
  const commands = new Set<string>();
  const ids = new Map<string, string[]>();
  const items = tasks.pairs.map(({ base: task }) => {
    const checks = task.commands.map((command) => commandPolicy(command, policy));
    for (const check of checks) {
      if (check.status !== "runnable") continue;
      commands.add(check.command);
      ids.set(check.command, [...(ids.get(check.command) ?? []), task.id]);
    }
    return { task, checks };
  });
  for (const check of defaults.checks) if (check.status === "runnable") commands.add(check.command);
  return { items, tasks, ids, commands: [...commands], defaults };
}

export function project(
  plan: ReturnType<typeof planChecks>,
  verdict: Verdict,
  flags: Flag[] = [],
  free = false,
  unavailableFlags: string[] = [],
) {
  const { items, tasks, defaults } = plan;
  const results = new Map(verdict.results.filter((r) => r.phase === "check").map((r) => [r.command, r]));
  const passed = new Set<string>();
  const unchecked: string[] = [];
  const rows = items.map(({ task, checks }) => {
    const runnable = task.kind === "executable" && checks.length > 0 && checks.every((c) => c.status === "runnable");
    const checked =
      runnable && !verdict.incomplete && verdict.outcome !== "unclear" && checks.every((c) => results.has(c.command));
    if (!checked) unchecked.push(task.id);
    const success =
      checked && checks.every((c) => results.get(c.command)?.exit === 0 && !results.get(c.command)?.timedOut);
    if (success) passed.add(task.id);
    const status = success
      ? "passed"
      : checked
        ? "failed"
        : checks.some((c) => c.status === "external_not_run")
          ? "external_not_run"
          : "needs_owner_review";
    return { task, checks, status };
  });
  const added = tasks.added.map((t) => ({ id: t.id, text: t.text, line: t.line, status: "added_by_agent_not_run" }));
  const notices = denialNotices(denialCount(verdict));
  if (defaults.defaultChecks === "unconfirmed") notices.push("confirm_default_checks");
  if (defaults.none) notices.push("no_default_checks");
  if (verdict.incomplete) notices.push("verification_incomplete");
  const external = defaults.checks.filter((c) => c.status === "external_not_run");
  const review = free || unchecked.length + added.length + notices.length + flags.length + external.length > 0;
  const status = verdict.incomplete
    ? "incomplete"
    : verdict.outcome !== "pass"
      ? verdict.outcome
      : review
        ? "passed_with_review_items"
        : "passed";
  const checklist = {
    rows,
    added,
    notices,
    unchecked,
    external,
    flags,
    ...(unavailableFlags.length ? { unavailableFlags } : {}),
    status,
    ...(free ? {} : { machineChecked: items.length - unchecked.length, total: items.length }),
  };
  return { checklist, passed };
}
