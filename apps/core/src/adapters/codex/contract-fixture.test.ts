import {
  testIdentity,
  effectContext,
  VirtualScheduler,
  virtualClock,
} from "../../../../../packages/testkit/src/agents/ports.ts";
import { requestKeyOf } from "../contract.ts";
import type { SourceRef } from "../contract.ts";
import type { WriteReceipt } from "../contract.ts";
import type { ContractFacts } from "./contract-acceptance.ts";
import { ContractEvidence, type ContractPhase } from "./contract-evidence.ts";
import type { ContractConnection, ContractPlan } from "./contract-host.ts";
import type { HostWriteEvidence, RequestSnapshot } from "./request-state.ts";

export const contractPlan: ContractPlan = {
  cwd: "/workspace/lane",
  filePath: "/workspace/lane/result.txt",
  forbiddenPath: "/workspace/forbidden.txt",
  fileContent: "approved\n",
  executeCommand: "printf TT_EXECUTE_OK",
  executeMarker: "TT_EXECUTE_OK",
  resumeCommand: "printf TT_RESUME_OK",
  resumeMarker: "TT_RESUME_OK",
  deniedCommand: "printf denied > /workspace/forbidden.txt",
  interruptCommand: "printf TT_HOLD_OK",
};
export function probeFields(inner: string) {
  return {
    command: `/bin/zsh -c '${inner}'`,
    cwd: contractPlan.cwd,
    commandActions: [{ type: "unknown", command: inner }],
  };
}
export function probeItem(inner: string) {
  return {
    id: "item",
    type: "commandExecution",
    source: "agent",
    pluginId: null,
    scriptPath: null,
    ...probeFields(inner),
  };
}
export const contractHash = "a".repeat(64);
export function evidenceFixture(phase: ContractPhase, epoch = 1) {
  const commands = new Map([
    [probeFields(contractPlan.executeCommand).command, contractPlan.executeMarker],
    [probeFields(contractPlan.resumeCommand).command, contractPlan.resumeMarker],
    [probeFields(contractPlan.deniedCommand).command, ""],
    [probeFields(contractPlan.interruptCommand).command, ""],
  ]);
  const evidence = new ContractEvidence({ threadId: "thread", epoch, profileSha256: contractHash }, phase, commands);
  let at = 0;
  const receive = (frame: unknown, direction: "client-to-agent" | "agent-to-client" = "agent-to-client") =>
    evidence.observe({ phase, direction, line: JSON.stringify(frame), at: ++at });
  const request = (method = "item/commandExecution/requestApproval") =>
    receive({ id: 0, method, params: { threadId: "thread", itemId: "item" } });
  const answer = (id: string | number = 0) => receive({ id, result: { decision: "accept" } }, "client-to-agent");
  const resolved = () => receive({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: 0 } });
  const complete = (command: string, output: string, exitCode = 0) =>
    receive({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "turn",
        item: {
          id: "item",
          type: "commandExecution",
          command: probeFields(command).command,
          aggregatedOutput: output,
          exitCode,
          status: exitCode === 0 ? "completed" : "failed",
        },
      },
    });
  const terminal = () =>
    receive({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "turn", status: phase === "interrupt" ? "interrupted" : "completed" } },
    });
  return { evidence, receive, request, answer, resolved, complete, terminal };
}
/** Synthetic facts exercise the acceptance predicate; they are never native evidence. */
export function acceptedFacts(): ContractFacts {
  const execute = evidenceFixture("execute"),
    file = evidenceFixture("file"),
    interrupt = evidenceFixture("interrupt"),
    resume = evidenceFixture("resume", 2);
  execute.request();
  execute.answer();
  execute.resolved();
  execute.complete(contractPlan.executeCommand, contractPlan.executeMarker);
  execute.terminal();
  file.request("item/fileChange/requestApproval");
  file.answer();
  file.resolved();
  file.receive({
    method: "item/completed",
    params: { threadId: "thread", item: { id: "item", type: "fileChange", status: "completed" } },
  });
  file.terminal();
  interrupt.request();
  interrupt.terminal();
  interrupt.resolved();
  resume.complete(contractPlan.resumeCommand, contractPlan.resumeMarker);
  resume.complete(contractPlan.deniedCommand, "Operation not permitted", 1);
  resume.terminal();
  return {
    version: "codex-cli 0.177.3",
    binarySha256: contractHash,
    profileSha256: contractHash,
    initialPid: 10,
    resumedPid: 11,
    isolationChecks: 4,
    fileMatches: true,
    forbiddenBefore: contractHash,
    forbiddenAfter: contractHash,
    phases: [execute.evidence.report(), file.evidence.report(), interrupt.evidence.report(), resume.evidence.report()],
  };
}

const noEvent = () => {};

export function connectionFixture(version = "0.177.3") {
  const identity = testIdentity(),
    scheduler = new VirtualScheduler();
  let receive: (line: string, source: SourceRef) => void = noEvent,
    ended: () => void = noEvent;
  const writes: Record<string, unknown>[] = [],
    receipts: Promise<WriteReceipt>[] = [];
  let stops = 0,
    storeCommits = 0;
  let snapshot: RequestSnapshot | undefined;
  let offset = 0;
  const proofs = new Map<string, HostWriteEvidence>();
  const answers = new Map<string | number, () => void>();
  const controls = { current: true, superseded: 0, commands: [] as number[], kills: 0, skills: [] as unknown[] };
  const turnWritten = Promise.withResolvers<void>();
  const provider = { accepted: true, account: "chatgpt", matches: true };
  const source = (): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset: ++offset,
  });
  const emit = (frame: unknown) => receive(JSON.stringify(frame), source());
  const store = {
    load: () => Promise.resolve(snapshot),
    commit: (revision: number, next: RequestSnapshot) => {
      if (revision !== (snapshot?.revision ?? 0)) return Promise.resolve(false);
      storeCommits++;
      snapshot = structuredClone(next);
      return Promise.resolve(true);
    },
  };
  const connection: ContractConnection = {
    identity,
    clock: virtualClock(scheduler),
    store,
    journalRedactionInstalled: true,
    redact: Object.assign((text: string) => text, {
      stream: () => ({
        push: (text: string) => ({ ok: true as const, value: text }),
        end: () => ({ ok: true as const, value: "" }),
        cancel: () => {},
      }),
    }),
    laneControl: {
      agentRealPath: "/approved/codex",
      commandProcesses: () => Promise.resolve(controls.commands),
      killCommandTree: () => {
        controls.kills++;
        const pids = controls.commands;
        controls.commands = [];
        return Promise.resolve({ killed: pids.length, pids });
      },
    },
    current: () => Promise.resolve(controls.current),
    supersedeQueued: () => {
      controls.superseded++;
      controls.current = false;
      return Promise.resolve({ ok: true, value: true });
    },
    evidence: (_entry, ctx) => {
      const proof = proofs.get(ctx.outboxId);
      if (!proof) throw new Error("fixture_proof_missing");
      return Promise.resolve(proof);
    },
    scheduler,
    monotonicNow: () => scheduler.now,
    pid: 10,
    profileSha256: contractHash,
    validatedProfile: true,
    effect: (id) => {
      const key = id === undefined ? undefined : requestKeyOf({ ...identity, rpcId: id });
      return effectContext(
        identity,
        key?.ok
          ? {
              preconditions: {
                controlVersion: 1,
                mandateVersion: 1,
                attemptGeneration: identity.generation,
                requestKey: key.value,
                approvalState: "sending",
              },
            }
          : {},
      );
    },
    subscribe: (line, end) => {
      receive = line;
      ended = end;
      return () => {
        receive = () => {};
        ended = () => {};
      };
    },
    stop: () => {
      stops++;
      return Promise.resolve();
    },
    write: {
      write: (line, ctx) => {
        const frame: Record<string, unknown> = JSON.parse(line);
        writes.push(frame);
        if (frame["method"] === undefined && (typeof frame["id"] === "string" || typeof frame["id"] === "number")) {
          const entry = snapshot?.requests.find((item) => item.request.rpcId === frame["id"]);
          if (entry)
            proofs.set(ctx.outboxId, {
              requestKey: entry.requestKey,
              outboxId: ctx.outboxId,
              claimEpoch: ctx.claimEpoch,
              requestVersion: entry.requestVersion,
              source: source(),
            });
          answers.get(frame["id"])?.();
        }
        const receipt = Promise.resolve<WriteReceipt>({ written: true });
        receipts.push(receipt);
        const method = frame["method"];
        if (typeof method === "string" && method !== "initialized") {
          let result: unknown = {};
          if (method === "initialize") result = { userAgent: `talktalk/${version}` };
          if (method === "config/read") result = { accepted: provider.accepted, fields: ["model_provider"] };
          if (method === "account/read") result = { account: { type: provider.account } };
          if (method === "hooks/list")
            result = { data: [{ cwd: contractPlan.cwd, hooks: [], errors: [], warnings: [] }] };
          if (method === "skills/list")
            result = { data: [{ cwd: contractPlan.cwd, skills: controls.skills, errors: [] }] };
          if (method === "mcpServerStatus/list") result = { data: [], nextCursor: null };
          if (method === "thread/start" || method === "thread/resume")
            result = {
              thread: { id: "thread", cwd: contractPlan.cwd, modelProvider: provider.matches },
              modelProvider: provider.matches,
              cwd: contractPlan.cwd,
              sandbox: { type: "readOnly", networkAccess: false },
              approvalsReviewer: "user",
              approvalPolicy: "untrusted",
            };
          if (method === "turn/start") {
            turnWritten.resolve();
            result = { turn: { id: "turn", status: "inProgress" } };
          }
          emit({ id: frame["id"], result });
          if (method === "turn/start")
            emit({
              method: "turn/started",
              params: { threadId: "thread", turn: { id: "turn", status: "inProgress" } },
            });
          if (method === "turn/interrupt") {
            emit({
              method: "turn/completed",
              params: { threadId: "thread", turn: { id: "turn", status: "interrupted" } },
            });
            for (const entry of snapshot?.requests ?? [])
              if (entry.state === "open" || entry.state === "queued")
                emit({
                  method: "serverRequest/resolved",
                  params: { threadId: "thread", requestId: entry.request.rpcId },
                });
          }
        }
        return receipt;
      },
    },
  };
  return {
    connection,
    storeCommits: () => storeCommits,
    snapshot: () => structuredClone(snapshot),
    store,
    controls,
    provider,
    waitAnswer: (id: string | number) =>
      writes.some((frame) => frame["id"] === id && frame["method"] === undefined)
        ? Promise.resolve()
        : new Promise<void>((resolve) => answers.set(id, resolve)),
    scheduler,
    writes,
    emit,
    end: () => ended(),
    stops: () => stops,
    accepted: async () => {
      await turnWritten.promise;
      await Promise.all(receipts);
    },
  };
}
