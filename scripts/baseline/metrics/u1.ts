// Whole-workflow numbers and U1 (dispatch, supervise, verify, merge, clean up). Definitions: DEFINITIONS.md §1–§2.
import {
  isCleanupAsk,
  isMergeApproval,
  isProgressAsk,
  isVerificationCommand,
  statusPollAgent,
} from "../lib/classify.ts";
import { ownerMessages, realLanes, allLanes, type Lane, type Mined } from "../lib/mined.ts";
import { countBy, eventsBetween, quantile, reworkRate, share, sortedRecord } from "../lib/stats.ts";

export function changeMetrics(mined: Mined) {
  const changes = mined.repos.changes;
  const tasks = { total: 0, executable: 0, prose: 0, none: 0 };
  for (const c of changes)
    for (const key of ["total", "executable", "prose", "none"] as const) tasks[key] += c.tasks[key];
  const dispatched = new Set(realLanes(mined).map((lane) => lane.change));
  const perChange = changes.map((c) => c.tasks.total);
  return {
    changes: changes.length,
    byRepo: sortedRecord(countBy(changes, (c) => c.repo)),
    archived: changes.filter((c) => c.archived).length,
    archivedWithUncheckedTasks: changes.filter((c) => c.archived && c.tasks.checked < c.tasks.total).length,
    activeAllTasksChecked: changes.filter((c) => !c.archived && c.tasks.total > 0 && c.tasks.checked === c.tasks.total)
      .length,
    dateFromMtime: changes.filter((c) => c.dateSource === "mtime").length,
    needingHumanStep: changes.filter((c) => c.needsHuman).length,
    dispatchedToALane: changes.filter((c) => dispatched.has(c.name)).length,
    notDispatched: changes.filter((c) => !dispatched.has(c.name)).length,
    tasks: {
      ...tasks,
      executableShare: share(tasks.executable, tasks.total),
      proseShare: share(tasks.prose, tasks.total),
      noneShare: share(tasks.none, tasks.total),
      perChangeMedian: quantile(perChange, 0.5),
      perChangeP25: quantile(perChange, 0.25),
      perChangeP75: quantile(perChange, 0.75),
      perChangeMax: Math.max(0, ...perChange),
    },
  };
}

export function laneMetrics(mined: Mined) {
  const lanes = realLanes(mined);
  const probe = allLanes(mined).filter((lane) => lane.probe);
  const herdr = countBy(
    mined.agents.herdr.filter((e) => e.outcome === "ok"),
    (e) => e.method,
  );
  return {
    total: lanes.length,
    byAgent: sortedRecord(countBy(lanes, (lane) => lane.agent)),
    distinctChanges: new Set(lanes.map((lane) => lane.change)).size,
    probeLanesExcluded: sortedRecord(countBy(probe, (lane) => lane.agent)),
    herdr: {
      worktreeCreateOk: herdr.get("worktree.create") ?? 0,
      worktreeRemoveOk: herdr.get("worktree.remove") ?? 0,
      agentStartOk: herdr.get("agent.start") ?? 0,
      agentPromptOk: herdr.get("agent.prompt") ?? 0,
      notificationShowOk: herdr.get("notification.show") ?? 0,
      callsWithError: mined.agents.herdr.filter((e) => e.outcome === "error").length,
    },
    liveWorktreesAtRunTime: mined.repos.liveWorktrees,
  };
}

export function statusPolls(mined: Mined) {
  const scheduled = mined.claude.messages.filter(
    (m) => m.origin === "scheduled" && statusPollAgent(m.text) !== undefined,
  );
  const owner = ownerMessages(mined);
  const typedCommands = owner.filter((m) => statusPollAgent(m.text) !== undefined);
  const freeText = owner.filter((m) => m.kind === "text" && isProgressAsk(m.text));
  const lanes = realLanes(mined).length;
  return {
    scheduledStatusCommands: scheduled.length,
    scheduledByAgent: sortedRecord(countBy(scheduled, (m) => statusPollAgent(m.text) ?? "")),
    ownerTypedStatusCommands: typedCommands.length,
    ownerFreeTextProgressAsks: freeText.length,
    manualPolls: typedCommands.length + freeText.length,
    manualPollsPerLane: share(typedCommands.length + freeText.length, lanes),
    allStatusChecksPerLane: share(scheduled.length + typedCommands.length + freeText.length, lanes),
  };
}

export function reworkMetrics(mined: Mined) {
  const lanes = realLanes(mined);
  const returns = new Map(lanes.map((lane) => [`${lane.agent}:${lane.id}`, lane.verificationFailures]));
  const codex = new Map(lanes.filter((l) => l.agent === "codex").map((l) => [l.id, l.verificationFailures]));
  return { allAgents: reworkRate(returns), codexOnly: reworkRate(codex) };
}

/** Lane verified by a check the coordinator ran itself vs. "done" on the lane's own report. */
export function verificationIndependence(mined: Mined) {
  const commands = mined.claude.toolUses
    .filter((use) => use.name === "Bash" && isVerificationCommand(use.command))
    .map((use) => use.command);
  const lanes = realLanes(mined);
  const ranCheck = (lane: Lane) => lane.change !== "" && commands.some((command) => command.includes(lane.change));
  const independent = lanes.filter((lane) => ranCheck(lane) || lane.verificationFailures > 0);
  return {
    lanes: lanes.length,
    coordinatorRanCheckInLane: lanes.filter(ranCheck).length,
    independentlyChecked: independent.length,
    selfReportOnly: lanes.length - independent.length,
    independentShare: share(independent.length, lanes.length),
  };
}

export function cleanupAndMerge(mined: Mined) {
  const owner = ownerMessages(mined).filter((m) => m.kind === "text");
  const dispatchSessions = new Set(
    mined.claude.messages.filter((m) => m.text.startsWith("/dispatch:")).map((m) => m.session),
  );
  const inDispatch = owner.filter((m) => dispatchSessions.has(m.session));
  return {
    dispatchSessions: dispatchSessions.size,
    ownerCleanupAsks: owner.filter((m) => isCleanupAsk(m.text)).length,
    ownerMergeApprovalsInDispatchSessions: inDispatch.filter((m) => isMergeApproval(m.text)).length,
  };
}

/**
 * Events to notice a blocked lane: for each answered lane question, the number of coordinator events
 * (scheduled status wakeups + owner messages) in the same repository's Claude sessions between the
 * lane's previous message and the answer. An upper bound: the lane's own "blocked" time is not logged.
 */
export function eventsToNotice(mined: Mined) {
  const repoOf = new Map(mined.repos.changes.map((c) => [c.name, c.canonical]));
  const coordinatorEvents = (repo: string) =>
    mined.claude.messages
      .filter((m) => m.origin !== "notification" && m.cwd.startsWith(repo))
      .map((m) => m.ts)
      .toSorted();
  const cache = new Map<string, string[]>();
  const counts: number[] = [];
  let unmapped = 0;
  for (const lane of realLanes(mined)) {
    const repo = repoOf.get(lane.change);
    for (const [index, message] of lane.messages.entries()) {
      if (message.kind !== "laneQuestionAnswer") continue;
      const previous = lane.messages[index - 1];
      if (repo === undefined || previous === undefined) {
        unmapped += 1;
        continue;
      }
      const events = cache.get(repo) ?? coordinatorEvents(repo);
      cache.set(repo, events);
      counts.push(eventsBetween(events, previous.ts, message.ts));
    }
  }
  return {
    answeredLaneQuestions: counts.length + unmapped,
    measured: counts.length,
    unmapped,
    median: quantile(counts, 0.5),
    p90: quantile(counts, 0.9),
    max: Math.max(0, ...counts),
    zeroEvents: counts.filter((n) => n === 0).length,
  };
}
