import { testIdentity, effectContext, VirtualScheduler } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { WriteReceipt } from "../contract.ts";
import type { ContractFacts } from "./contract-acceptance.ts";
import { ContractEvidence, type ContractPhase } from "./contract-evidence.ts";
import type { ContractConnection, ContractPlan } from "./contract-host.ts";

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
export const contractHash = "a".repeat(64);
export function evidenceFixture(phase: ContractPhase, epoch = 1) {
  const commands = new Map([
    [contractPlan.executeCommand, contractPlan.executeMarker],
    [contractPlan.resumeCommand, contractPlan.resumeMarker],
    [contractPlan.deniedCommand, ""],
    [contractPlan.interruptCommand, ""],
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
          command,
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
    version: "codex-cli 0.173.0",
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

export function connectionFixture(version = "0.173.0") {
  const identity = testIdentity(),
    scheduler = new VirtualScheduler();
  let receive: (line: string) => void = noEvent,
    ended: () => void = noEvent;
  const writes: Record<string, unknown>[] = [],
    receipts: Promise<WriteReceipt>[] = [];
  let stops = 0;
  const emit = (frame: unknown) => receive(JSON.stringify(frame));
  const connection: ContractConnection = {
    identity,
    scheduler,
    monotonicNow: () => scheduler.now,
    pid: 10,
    profileSha256: contractHash,
    validatedProfile: true,
    effect: () => effectContext(identity),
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
      write: (line) => {
        const frame: Record<string, unknown> = JSON.parse(line);
        writes.push(frame);
        const receipt = Promise.resolve<WriteReceipt>({ written: true });
        receipts.push(receipt);
        const method = frame["method"];
        if (typeof method === "string" && method !== "initialized") {
          let result: unknown = {};
          if (method === "initialize") result = { userAgent: `talktalk/${version}` };
          if (method === "account/read") result = { account: { type: "chatgpt" } };
          if (method === "hooks/list")
            result = { data: [{ cwd: contractPlan.cwd, hooks: [], errors: [], warnings: [] }] };
          if (method === "mcpServerStatus/list") result = { data: [], nextCursor: null };
          if (method === "thread/start" || method === "thread/resume")
            result = {
              thread: { id: "thread", cwd: contractPlan.cwd },
              cwd: contractPlan.cwd,
              sandbox: { type: "readOnly", networkAccess: false },
              approvalsReviewer: "user",
              approvalPolicy: "untrusted",
            };
          if (method === "turn/start") result = { turn: { id: "turn", status: "inProgress" } };
          emit({ id: frame["id"], result });
        }
        return receipt;
      },
    },
  };
  return {
    connection,
    scheduler,
    writes,
    emit,
    end: () => ended(),
    stops: () => stops,
    accepted: () => Promise.all(receipts),
  };
}
