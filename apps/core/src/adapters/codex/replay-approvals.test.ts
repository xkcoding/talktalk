import { expect } from "bun:test";

import {
  effectContext,
  testIdentity,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import type { Fixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import type { AgentEvent } from "../contract.ts";
import { decisionPorts, type DecisionAuthorization } from "./decisions.ts";
import { decodeEnvelope } from "./envelope.ts";
import { assertFixture } from "./replay-assert.test.ts";
import type { RequestSnapshot } from "./request-state.ts";
import { CodexRequests } from "./requests.ts";
import { CodexResolution } from "./resolution.ts";

export const approvalVariants = [
  "command-accept",
  "command-decline",
  "command-s4-decline",
  "command-two-ids",
  "command-missing-item",
  "command-unavailable-accept",
  "file-accept",
  "file-decline",
  "file-grant-root",
  "file-completed",
  "file-failed",
  "file-declined",
  "resolution-answered",
  "resolution-cleared",
  "resolution-queued-clear",
  "resolution-unknown",
  "resolution-duplicate",
  "network-known",
  "network-different-port",
  "network-missing-port",
  "network-multiple",
  "permission-subset",
  "permission-session",
  "question-routing",
  "question-timer",
  "question-late",
] as const;

function authorization(scenario: string): DecisionAuthorization {
  if (scenario.startsWith("permission-"))
    return JSON.parse(
      JSON.stringify({
        kind: "permissions",
        by: "owner",
        scope: scenario === "permission-session" ? "session" : "turn",
        permissions: { fileSystem: { read: ["/lane/a"], write: null } },
      }),
    );
  if (scenario.startsWith("question-")) return { kind: "answers", by: "owner", answers: { q: ["A"] } };
  const decision =
    scenario === "file-decline" || scenario.includes("command-decline") || scenario === "command-s4-decline"
      ? "decline"
      : "accept";
  if (scenario.startsWith("network-"))
    return {
      kind: "decision",
      by: "grant",
      decision,
      network: { host: "example.invalid", protocol: "https", port: 443 },
      releasesDestination: true,
    };
  return { kind: "decision", by: scenario === "command-missing-item" ? "grant" : "owner", decision };
}

export async function replayApprovals(fixture: Fixture): Promise<readonly unknown[]> {
  const scenario = fixture.manifest.scenario.replace("matrix-", "");
  const identity = testIdentity(),
    events: AgentEvent[] = [],
    outbound: unknown[] = [];
  let saved: RequestSnapshot | undefined,
    offset = 0;
  const source = (journalOffset: number) => ({
    kind: "journal" as const,
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset,
  });
  const opened = await CodexRequests.open({
    identity,
    clock: virtualClock(new VirtualScheduler()),
    redact: (text) => text,
    onEvent: () => {},
    store: {
      load: () => Promise.resolve(saved),
      commit: (revision, next, added) => {
        expect(revision).toBe(saved?.revision ?? 0);
        saved = structuredClone(next);
        events.push(...added);
        return Promise.resolve(true);
      },
    },
  });
  if (!opened.ok) throw new Error("replay_open_failed");
  const book = opened.value;
  const response = new CodexResolution(
    book,
    identity,
    decisionPorts({
      current: () => Promise.resolve(true),
      authorize: () => Promise.resolve({ ok: true, value: authorization(scenario) }),
      destination: () => ({
        host: "example.invalid",
        protocol: "https",
        port: scenario === "network-missing-port" ? null : scenario === "network-different-port" ? 8443 : 443,
      }),
      write: (entry, ctx, result) => {
        outbound.push({ id: entry.request.rpcId, result });
        if (scenario === "resolution-unknown") return Promise.reject(new Error("synthetic-write-loss"));
        return Promise.resolve({
          written: true,
          evidence: {
            requestKey: entry.requestKey,
            outboxId: ctx.outboxId,
            claimEpoch: ctx.claimEpoch,
            requestVersion: entry.requestVersion,
            source: source(offset),
          },
        });
      },
    }),
  );
  let queuedVersion: number | undefined;
  for (const record of fixture.records) {
    offset = record.ordinal;
    if (record.direction === "agent-to-client") {
      const frame = decodeEnvelope(JSON.stringify(record.frame));
      if (frame === undefined) throw new Error("replay_frame_invalid");
      expect((await book.consume(frame, source(offset))).ok).toBe(true);
    } else if (record.direction === "control") {
      // A zero logical-time control is the explicitly scripted caller operation, never an agent timer.
      const entry = book.snapshot().requests[0];
      if (entry === undefined) throw new Error("replay_request_missing");
      const intent = scenario.startsWith("question-")
        ? "answers"
        : authorization(scenario).kind === "decision" &&
            (scenario === "file-decline" || (scenario.includes("decline") && scenario.startsWith("command-")))
          ? "decline"
          : "accept";
      const ctx = effectContext(identity, {
        preconditions: {
          controlVersion: 1,
          mandateVersion: 1,
          attemptGeneration: 1,
          requestKey: entry.requestKey,
          ...(scenario.startsWith("question-")
            ? { questionState: "sending" as const }
            : { approvalState: "sending" as const }),
        },
      });
      if (scenario === "resolution-queued-clear" && queuedVersion !== undefined)
        await response.send(entry.requestKey, queuedVersion);
      else {
        const queued = await response.queue(entry.requestKey, entry.requestVersion, intent, ctx);
        if (queued.ok) {
          queuedVersion = queued.value.requestVersion;
          if (scenario !== "resolution-queued-clear") await response.send(entry.requestKey, queuedVersion);
        }
      }
    }
  }
  const requests: unknown[] = [];
  for (const entry of book.snapshot().requests)
    requests.push({
      id: entry.request.rpcId,
      state: entry.state,
      ...(entry.itemStatus === undefined ? {} : { itemStatus: entry.itemStatus }),
      ...(entry.context.request.grantRoot === undefined ? {} : { grantRoot: entry.context.request.grantRoot }),
    });
  const result = {
    outbound,
    requests,
    resolutions: events.filter((event) => event.type === "request.resolved").map((event) => event.resolution),
  };
  assertFixture(result, fixture.expected[0]);
  return outbound;
}
