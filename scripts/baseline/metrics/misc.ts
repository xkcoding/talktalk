// Whole-workflow volume, U4 (second opinions), U5 (scheduled digest), cross-cutting. DEFINITIONS.md §1, §4–§6.
import { classifyLaneMessage, credentialScan, hasCredential, isReviewPrompt } from "../lib/classify.ts";
import { ownerMessages, realLanes, type Mined } from "../lib/mined.ts";
import { countBy, parallelSessions, sortedRecord, type Dated } from "../lib/stats.ts";
import { missedCycles, weeklyDueDates } from "../sources/digest.ts";

/** When the 2026-12-09 mining parsed the transcripts (between the last session it saw, 11:24:14Z, and its report, 11:24:53Z). */
const ORIGINAL_RAN_AT = "2026-12-09T11:24:30Z";

export function volumeMetrics(mined: Mined) {
  const { claude, codex, agents } = mined;
  const probe = new Set(claude.sessions.filter((s) => s.probe).map((s) => s.id));
  const excluded = mined.config.originalMining.excludedClaudeSession;
  const asOriginal = claude.messages.filter(
    (m) => m.session !== excluded && m.origin !== "notification" && m.ts < ORIGINAL_RAN_AT,
  );
  const owner = ownerMessages(mined);
  const laneSessions = new Set(realLanes(mined).map((l) => l.id));
  const cliHandwritten = codex.history.filter((r) => classifyLaneMessage(r.text) === "handwritten");
  const typed = agents.typedPrompts.filter(
    (p) => !p.text.startsWith("/") && !mined.config.probePathPatterns.some((pattern) => p.cwd.includes(pattern)),
  );
  return {
    claudeSessions: {
      withOwnerMessage: new Set(owner.map((m) => m.session)).size,
      nonProbeWithAnyMessage: claude.sessions.filter((s) => !s.probe).length,
      probeExcluded: probe.size,
      asOriginal: new Set(asOriginal.map((m) => m.session)).size,
      subagentTranscriptsNotCounted: claude.subagentFiles,
    },
    claudeUserMessages: {
      owner: owner.length,
      ownerTyped: owner.filter((m) => m.kind === "text").length,
      ownerSlashCommands: owner.filter((m) => m.kind === "cmd").length,
      scheduled: claude.messages.filter((m) => m.origin === "scheduled").length,
      asOriginal: asOriginal.length,
    },
    handwrittenRequestsToOtherAgents: {
      total: cliHandwritten.length + codex.desktopTurns.length + typed.length,
      codexCli: cliHandwritten.length,
      codexCliInsideLanes: cliHandwritten.filter((r) => laneSessions.has(r.session)).length,
      codexDesktop: codex.desktopTurns.length,
      codexDesktopThreads: new Set(codex.desktopTurns.map((t) => t.thread)).size,
      codexDesktopThreadsInIndex: codex.threads.filter((t) => t.kind === "desktop" && !t.probe).length,
      ompAndAgyTyped: typed.length,
      desktopRolloutsMissing: codex.missingRollouts,
    },
    commits: { total: mined.repos.commits.total, reposTouched: mined.repos.commits.perRepo.size },
    reposDiscovered: new Set(mined.repos.checkouts.map((c) => c.canonical)).size,
  };
}

export function parallelMetrics(mined: Mined) {
  const owner: Dated[] = ownerMessages(mined);
  const probe = new Set(mined.claude.sessions.filter((s) => s.probe).map((s) => s.id));
  const anyOrigin: Dated[] = mined.claude.messages.filter((m) => m.origin !== "notification" && !probe.has(m.session));
  const lanes = realLanes(mined).flatMap((lane) => lane.messages.map((m) => ({ session: lane.id, ts: m.ts })));
  const desktop = mined.codex.desktopTurns.map((t) => ({ session: t.thread, ts: t.ts }));
  return {
    claudeOwnerSessions: parallelSessions(owner),
    claudeAnyOriginSessions: parallelSessions(anyOrigin),
    allAgentSessions: parallelSessions([...owner, ...desktop, ...lanes]),
  };
}

/**
 * Peer reviews: sessions on codex (threads opened by Claude Code), agy and omp whose first prompt asks
 * for a review, outside probe workspaces and lanes. One request = reviews in the same workspace that
 * start within 30 minutes of the first one; models per request = distinct agents in that group.
 */
export function secondOpinionMetrics(mined: Mined) {
  const probe = new Set(mined.claude.sessions.filter((s) => s.probe).map((s) => s.id));
  const skillInvocations = mined.claude.toolUses.filter(
    (u) => !probe.has(u.session) && u.name === "Skill" && /(^|:)peer$/.test(u.skill),
  ).length;
  const peers = [
    ...mined.codex.threads
      .filter((t) => t.originator === "Claude Code" && t.kind !== "guardian" && !t.probe)
      .map((t) => ({ model: "codex", ts: t.createdAt, workspace: t.cwd })),
    ...mined.agents.sessions
      .filter((s) => s.agent !== "pi" && !s.probe && s.laneChange === undefined && isReviewPrompt(s.firstPrompt))
      .map((s) => ({ model: s.agent, ts: s.ts, workspace: s.cwd })),
  ].toSorted((a, b) => a.ts.localeCompare(b.ts));
  const requests = groupRequests(peers);
  const models = requests.map((group) => new Set(group.map((p) => p.model)).size);
  return {
    claudePeerSkillInvocations: skillInvocations,
    peerReviewSessionsByModel: sortedRecord(countBy(peers, (p) => p.model)),
    requests: requests.length,
    requestsWithTwoOrMoreModels: models.filter((n) => n >= 2).length,
    modelsPerRequestMax: Math.max(0, ...models),
  };
}

/** Last path segment of a workspace (agy stores a JSON array of URIs). */
export const workspaceKey = (workspace: string): string =>
  workspace
    .replaceAll(/["[\]]/g, "")
    .split("/")
    .findLast((part) => part.length > 0) ?? "";

/** Groups time-sorted peer sessions into requests: same workspace, within 30 minutes of the group's first. */
export function groupRequests<T extends { ts: string; workspace: string }>(sorted: readonly T[]): T[][] {
  const halfHour = 30 * 60_000;
  const groups: T[][] = [];
  for (const item of sorted) {
    const key = workspaceKey(item.workspace);
    const open = groups.find((group) => {
      const first = group[0];
      return (
        first !== undefined &&
        workspaceKey(first.workspace) === key &&
        Date.parse(item.ts) - Date.parse(first.ts) <= halfHour
      );
    });
    if (open === undefined) groups.push([item]);
    else open.push(item);
  }
  return groups;
}

export function digestMetrics(mined: Mined) {
  const runs = mined.codex.threads.filter((t) => t.kind === "automation").map((t) => t.createdAt);
  const due = weeklyDueDates(mined.config.window.start, mined.config.window.end);
  const sections = mined.digest.sections.filter((s) => s.date >= (due[0] ?? "") && s.date <= mined.config.window.end);
  const missed = missedCycles(due, runs);
  const ownerAsked = sections.filter((s) => s.ownerAsked);
  return {
    tool: "codex-app-automation",
    schedule: mined.digest.schedule ?? null,
    dueCycles: due.length,
    automationRuns: runs.length,
    cyclesWithoutAnyRun: missed,
    memorySections: sections.length,
    publishedSections: sections.filter((s) => s.published).length,
    ownerLearnedByAsking: ownerAsked.map((s) => s.date),
    lateDeliveries: sections.filter((s) => s.lateDelivery).map((s) => s.date),
    blockedOnHumanStep: sections.filter((s) => s.blockedOnHuman).map((s) => s.date),
    silentFailures: ownerAsked.length,
    silentFailuresIncludingMissedCycles: ownerAsked.length + missed.length,
  };
}

export function credentialMetrics(mined: Mined) {
  let pasteBlocks = 0;
  let credentialPasteBlocks = 0;
  let messagesWithPaste = 0;
  let inlineMessages = 0;
  for (const m of ownerMessages(mined)) {
    const scan = credentialScan(m.text);
    pasteBlocks += scan.pasteBlocks;
    credentialPasteBlocks += scan.credentialPasteBlocks;
    if (scan.pasteBlocks > 0) messagesWithPaste += 1;
    if (scan.inline) inlineMessages += 1;
  }
  const codexRows = mined.codex.history.filter((r) => hasCredential(r.text)).length;
  const desktop = mined.codex.desktopTurns.filter((t) => hasCredential(t.text)).length;
  return {
    claude: { messagesWithPaste, pasteBlocks, credentialPasteBlocks, inlineCredentialMessages: inlineMessages },
    codexCliRowsWithCredential: codexRows,
    codexDesktopTurnsWithCredential: desktop,
    credentialItemsTotal: credentialPasteBlocks + inlineMessages + codexRows + desktop,
  };
}
