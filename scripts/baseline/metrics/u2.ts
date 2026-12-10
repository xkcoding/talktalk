// U2 (relay mid-task decisions and authorizations). Definitions: DEFINITIONS.md §3.
import {
  actionClass,
  authorizationOf,
  classifyLaneMessage,
  mentionsAuthorization,
  normalizeAsk,
  splitQuestionAnswer,
} from "../lib/classify.ts";
import { ownerMessages, realLanes, type Mined } from "../lib/mined.ts";
import { countBy, repeats, share, sortedRecord } from "../lib/stats.ts";

export function relayMetrics(mined: Mined) {
  const lanes = realLanes(mined).filter((lane) => lane.agent === "codex");
  const kinds = countBy(
    lanes.flatMap((lane) => lane.messages),
    (m) => m.kind,
  );
  const verificationFailed = kinds.get("verificationFailed") ?? 0;
  const coordinatorNotes = kinds.get("coordinatorNote") ?? 0;
  const answers = kinds.get("laneQuestionAnswer") ?? 0;
  return {
    messagesIntoLanesByKind: sortedRecord(kinds),
    originalDefinitionCount: verificationFailed + coordinatorNotes,
    verificationReturns: verificationFailed,
    decisionRelays: coordinatorNotes + answers,
    coordinatorNotes,
    answeredLaneQuestions: answers,
    lanesWithAQuestion: lanes.filter((lane) => lane.messages.some((m) => m.kind === "laneQuestionAnswer")).length,
    decisionRelaysPerLane: share(coordinatorNotes + answers, lanes.length),
  };
}

export function authorizationMetrics(mined: Mined) {
  const allRows = mined.codex.history;
  const laneRows = realLanes(mined).flatMap((lane) => lane.messages.map((m) => ({ lane: lane.id, ...m })));
  const grants = laneRows.flatMap((row) => {
    const auth = authorizationOf(row.text);
    return auth === undefined ? [] : [{ lane: row.lane, cls: actionClass(row.text), ...auth }];
  });
  return {
    originalDefinitionCount: allRows.filter((row) => mentionsAuthorization(row.text)).length,
    originalCountInsideVerificationFailures: allRows.filter(
      (row) => mentionsAuthorization(row.text) && classifyLaneMessage(row.text) === "verificationFailed",
    ).length,
    grants: grants.length,
    oneShotGrants: grants.filter((g) => g.oneShot).length,
    bySource: sortedRecord(countBy(grants, (g) => g.source)),
    byActionClass: sortedRecord(countBy(grants, (g) => g.cls)),
    lanesWithAGrant: new Set(grants.map((g) => g.lane)).size,
  };
}

/** Lane questions and grants grouped by action class: the same class asked again (anywhere / in the same lane). */
export function repeatedQuestions(mined: Mined) {
  const items = realLanes(mined).flatMap((lane) =>
    lane.messages
      .filter((m) => m.kind === "laneQuestionAnswer" || authorizationOf(m.text) !== undefined)
      .map((m) => ({
        lane: lane.id,
        cls: actionClass(m.kind === "laneQuestionAnswer" ? splitQuestionAnswer(m.text).question : m.text),
      })),
  );
  const acrossLanes = repeats(items.map((i) => i.cls));
  const withinLane = repeats(items.map((i) => `${i.lane}|${i.cls}`));
  const owner = ownerMessages(mined).filter((m) => m.kind === "text" && normalizeAsk(m.text).length >= 8);
  const ownerAsks = repeats(owner.map((m) => normalizeAsk(m.text)));
  return {
    laneQuestionsAndGrants: items.length,
    byActionClass: sortedRecord(countBy(items, (i) => i.cls)),
    actionClassesAskedMoreThanOnce: acrossLanes.repeatedKeys,
    repeatAsksAcrossLanes: acrossLanes.extraOccurrences,
    repeatAsksWithinSameLane: withinLane.extraOccurrences,
    ownerRepeatedRequests: { distinctRepeated: ownerAsks.repeatedKeys, extraOccurrences: ownerAsks.extraOccurrences },
  };
}
