import type { AgentsData } from "../sources/agents.ts";
import type { ClaudeData } from "../sources/claude.ts";
import type { CodexData, HistoryRow } from "../sources/codex.ts";
import type { DigestSchedule, DigestSection } from "../sources/digest.ts";
import type { ChangeRecord, RepoCheckout } from "../sources/repos.ts";
// Everything the miner loaded, plus the unified lane model shared by the metric modules.
import { classifyLaneMessage, type LaneMessageKind, laneChangeName } from "./classify.ts";
import type { Config, Window } from "./io.ts";

export interface Mined {
  readonly config: Config;
  readonly window: Window;
  readonly claude: ClaudeData;
  readonly codex: CodexData;
  readonly agents: AgentsData;
  readonly repos: {
    readonly checkouts: RepoCheckout[];
    readonly labels: ReadonlyMap<string, string>;
    readonly commits: { total: number; perRepo: ReadonlyMap<string, number> };
    readonly changes: ChangeRecord[];
    readonly liveWorktrees: number;
  };
  readonly digest: { schedule: DigestSchedule | undefined; sections: DigestSection[] };
  /** OpenSpec decisions recorded in this repo's vision (D-xxx rows), for the U3 eval inventory. */
  readonly visionDecisions: number;
}

export interface LaneMessage {
  readonly ts: string;
  readonly kind: LaneMessageKind;
  readonly text: string;
}

export interface Lane {
  readonly agent: "codex" | "omp" | "pi" | "agy";
  readonly id: string;
  readonly change: string;
  readonly start: string;
  readonly probe: boolean;
  readonly verificationFailures: number;
  /** Messages sent into the lane (Codex CLI history only; other agents keep no per-message log here). */
  readonly messages: LaneMessage[];
}

/** Codex lanes: history sessions that contain a `/goal Apply the OpenSpec change` row. */
export function codexLanes(history: readonly HistoryRow[]): Lane[] {
  const bySession = new Map<string, HistoryRow[]>();
  for (const row of history) bySession.set(row.session, [...(bySession.get(row.session) ?? []), row]);
  const lanes: Lane[] = [];
  for (const [id, rows] of bySession) {
    const messages = rows
      .toSorted((a, b) => a.ts.localeCompare(b.ts))
      .map((row) => ({ ts: row.ts, kind: classifyLaneMessage(row.text), text: row.text }));
    const dispatch = messages.find((m) => m.kind === "dispatch");
    if (dispatch === undefined) continue;
    lanes.push({
      agent: "codex",
      id,
      change: laneChangeName(dispatch.text) ?? "",
      start: dispatch.ts,
      probe: false,
      verificationFailures: messages.filter((m) => m.kind === "verificationFailed").length,
      messages,
    });
  }
  return lanes.toSorted((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

export function allLanes(mined: Mined): Lane[] {
  const others: Lane[] = mined.agents.sessions.flatMap((s) =>
    s.laneChange === undefined
      ? []
      : [
          {
            agent: s.agent,
            id: s.id,
            change: s.laneChange,
            start: s.ts,
            probe: s.probe,
            verificationFailures: s.verificationFailures,
            messages: [],
          },
        ],
  );
  return [...codexLanes(mined.codex.history), ...others];
}

export const realLanes = (mined: Mined): Lane[] => allLanes(mined).filter((lane) => !lane.probe);

/** Owner-origin Claude messages outside probe sessions. */
export function ownerMessages(mined: Mined) {
  const probe = new Set(mined.claude.sessions.filter((s) => s.probe).map((s) => s.id));
  return mined.claude.messages.filter((m) => m.origin === "human" && !probe.has(m.session));
}
