import type { EvidenceId, TaskId } from "@talktalk/protocol";

import type { Candidate } from "../dispatch/domain/done-guard.ts";
import type { Ports } from "../kernel/ports.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { RecordRow } from "../store/types.ts";
import { planChecks, project } from "./checklist.ts";
import { attempts, report } from "./classify.ts";
import { defaultsFor } from "./default-checks.ts";
import { evidenceFiles } from "./evidence.ts";
import type { gitInputs } from "./inputs.ts";
import { runChecks, type RunConfig, type SandboxInput, type SandboxRun } from "./runner.ts";
import { tamper } from "./tamper.ts";

export type Execution = {
  ports: Ports;
  redactor: Redactor;
  control: string;
  config: RunConfig;
  tools: Record<string, string>;
  sandbox: SandboxRun;
  records: readonly RecordRow[];
  repoId: string;
  changeId: string;
  taskId: TaskId;
  candidate: Candidate;
  evidenceRef: EvidenceId;
  checkout: () => Promise<
    Pick<SandboxInput, "dir" | "temp" | "gitAccess"> & { ignoredFilesReused: boolean; dispose: () => Promise<void> }
  >;
};
export async function verifyCandidate(
  ex: Execution,
  source: Awaited<ReturnType<typeof gitInputs>>,
  signal: AbortSignal,
) {
  const { ports, candidate, redactor, evidenceRef, config } = ex;
  const { baseTasks, candidateTasks, detected, free, files, path, outside } = source;
  const defaults = defaultsFor(
    ex.records,
    ex.repoId,
    free ? undefined : ex.changeId,
    free ? [] : detected,
    config.policy,
  );
  const plan = planChecks(free ? "" : baseTasks, free ? "" : candidateTasks, defaults, config.policy);
  let ignoredFilesReused = false,
    cleanupFailed = false;
  const verdict = await attempts(async () => {
    signal.throwIfAborted();
    try {
      const workspace = await ex.checkout();
      try {
        ignoredFilesReused ||= workspace.ignoredFilesReused;
        return await runChecks(ports, ex.sandbox, workspace, config, plan.commands, signal);
      } finally {
        try {
          await workspace.dispose();
        } catch {
          // Never replace a completed check with a checkout error.
          cleanupFailed = true;
        }
      }
    } catch {
      signal.throwIfAborted();
      return [
        {
          command: "checkout",
          phase: "prepare",
          durationMs: 0,
          exit: null,
          output: "verification environment unavailable",
          denials: 0,
          timedOut: false,
        },
      ];
    }
  });
  signal.throwIfAborted();
  const { passed } = project(plan, verdict);
  const flags = tamper({
    tasks: plan.tasks,
    path,
    passed,
    files,
    outside,
    redactor,
    definitions: config.policy?.checkFiles ?? [],
  });
  const { checklist } = project(plan, verdict, flags, free);
  if (cleanupFailed) checklist.notices.push("checkout_cleanup_failed");
  const reviewFlags = flags.map((f) => Object.assign({ type: "tamper_flag" }, f));
  const extra = verdict.incomplete ? [{ id: "verification_incomplete" }] : [];
  const sealed = evidenceFiles(ex.control, redactor).write({
    taskId: ex.taskId,
    candidate,
    evidenceRef,
    verdict,
    baseTasks,
    configuration: { config, defaults },
    tools: ex.tools,
    flags: [...reviewFlags, ...extra],
    defaultChecks: defaults.defaultChecks,
    defaults: defaults.checks.map((c) => c.command),
    ignoredFilesReused,
    checklist,
    ...(free ? { diff: source.diff, logs: source.logs } : {}),
  });
  return {
    ...sealed,
    checklist,
    flags,
    report: { ...report(candidate, evidenceRef, verdict, plan.ids, redactor), bundleDigest: sealed.ref.digest, free },
  };
}
