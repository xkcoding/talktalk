// Real task sources for step-07 evals, by use case. Public output: counts by redacted repo label.
// Private output (gitignored out/private/): the concrete ids, so step 07 can pick and hold out tasks.
import { ownerMessages, realLanes, type Mined } from "../lib/mined.ts";
import { countBy, sortedRecord } from "../lib/stats.ts";

export function evalInventory(mined: Mined) {
  const changes = mined.repos.changes;
  const graded = changes.filter(
    (c) => c.tasks.total > 0 && c.tasks.checked === c.tasks.total && c.tasks.executable > 0,
  );
  const repoOf = new Map(changes.map((c) => [c.name, c.repo]));
  const lanes = realLanes(mined);
  const lanesWithOutcome = lanes.filter((l) => l.agent === "codex");
  const questions = lanes.flatMap((l) =>
    l.messages.filter((m) => m.kind === "laneQuestionAnswer").map((m) => ({ lane: l.id, change: l.change, ts: m.ts })),
  );
  const notes = lanes.flatMap((l) =>
    l.messages.filter((m) => m.kind === "coordinatorNote").map((m) => ({ lane: l.id, ts: m.ts })),
  );

  // U3: an owner /opsx:explore later followed by /opsx:propose in the same Claude session.
  const bySession = new Map<string, string[]>();
  for (const message of ownerMessages(mined).filter((m) => m.kind === "cmd")) {
    bySession.set(message.session, [...(bySession.get(message.session) ?? []), message.text]);
  }
  const exploreToPropose = [...bySession].filter(([, cmds]) => {
    const explore = cmds.findIndex((c) => c.startsWith("/opsx:explore"));
    return explore !== -1 && cmds.slice(explore + 1).some((c) => c.startsWith("/opsx:propose"));
  });
  const runs = mined.codex.threads.filter((t) => t.kind === "automation");

  const publicView = {
    U1: {
      changesReplayableWithCommandGrader: graded.length,
      changesReplayableByRepo: sortedRecord(countBy(graded, (c) => c.repo)),
      changesNeedingHumanStep: changes.filter((c) => c.needsHuman).length,
      lanesWithKnownOutcome: lanesWithOutcome.length,
      lanesReturnedAtLeastOnce: lanesWithOutcome.filter((l) => l.verificationFailures > 0).length,
      lanesByRepo: sortedRecord(countBy(lanes, (l) => repoOf.get(l.change) ?? "unmapped")),
    },
    U2: {
      answeredLaneQuestions: questions.length,
      coordinatorNotes: notes.length,
      byRepo: sortedRecord(countBy(questions, (q) => repoOf.get(q.change) ?? "unmapped")),
    },
    U3: {
      claudeSessionsExploreThenPropose: exploreToPropose.length,
      talktalkVisionDecisions: mined.visionDecisions,
    },
    U4: { note: "see secondOpinions.requests (each has stored peer answers)" },
    U5: { digestAutomationRuns: runs.length },
  };
  const privateView = {
    U1: {
      replayableChanges: graded.map((c) => ({ repo: c.canonical, name: c.name, archived: c.archived, date: c.date })),
      lanes: lanes.map((l) => ({ agent: l.agent, id: l.id, change: l.change, returns: l.verificationFailures })),
    },
    U2: { questions, notes },
    U3: { sessions: exploreToPropose.map(([session]) => session) },
    U5: { runs: runs.map((t) => ({ id: t.id, createdAt: t.createdAt })) },
  };
  return { publicView, privateView };
}
