import type { Ports } from "../kernel/ports.ts";
import { noHooks, type VerifyHooks } from "./hooks.ts";
import { commandPolicy, type CheckPolicy } from "./policy.ts";

export type SandboxInput = {
  phase: "prepare" | "check";
  dir: string;
  temp: string;
  gitAccess?: { metadata: string; objects: string } | undefined;
  argv: string[];
  env: Record<string, string>;
  registries: readonly string[];
  signal: AbortSignal;
  onStart?: (pid: number) => void;
  /** Stop the command deadline before collecting bounded OS diagnostics. */
  onExit?: () => void;
};
export function denialSummary(observed: number, unavailable = false) {
  const notices: string[] = [];
  if (observed) notices.push("sandbox_denials");
  if (unavailable) notices.push("denial_count_unavailable");
  return {
    denials: unavailable ? null : observed,
    ...(unavailable && observed ? { observedDenials: observed } : {}),
    notices,
  };
}
type Exit = {
  notices?: string[];
  infrastructure?: boolean;
  exit: number | null;
  output: string;
  denials: number | null;
  observedDenials?: number;
};
export type SandboxRun = (input: SandboxInput) => Promise<Exit>;
export type Result = Exit & { phase: SandboxInput["phase"]; command: string; durationMs: number; timedOut: boolean };
export type RunConfig = {
  prepare?: string;
  registries?: readonly string[];
  timeoutMs: number;
  policy?: CheckPolicy;
  toolPath?: string;
};

export async function runChecks(
  ports: Pick<Ports, "clock" | "scheduler">,
  sandbox: SandboxRun,
  workspace: Pick<SandboxInput, "dir" | "temp" | "gitAccess">,
  config: RunConfig,
  commands: readonly string[],
  signal: AbortSignal,
  hooks: VerifyHooks = noHooks,
) {
  const results: Result[] = [];
  const { dir, temp } = workspace;
  if (!(config.timeoutMs > 0 && Number.isSafeInteger(config.timeoutMs))) throw Error("Invalid timeout");
  async function execute(command: string, phase: SandboxInput["phase"]) {
    signal.throwIfAborted();
    const start = ports.clock.monotonicMs();
    const controller = new AbortController();
    const timeout = Promise.withResolvers<Exit>();
    const cancel = ports.scheduler.after(config.timeoutMs, () => {
      controller.abort();
      timeout.resolve({ exit: null, output: "timeout", ...denialSummary(0, true) });
    });
    const combined = AbortSignal.any([signal, controller.signal]);
    const env = {
      HOME: temp,
      TMPDIR: temp,
      LANG: "C",
      PATH: config.toolPath ?? "/usr/bin:/bin:/opt/homebrew/bin",
      OPENSPEC_TELEMETRY: "0",
      CI: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    let result: Exit;
    try {
      const run = sandbox({
        phase,
        dir,
        temp,
        gitAccess: workspace.gitAccess,
        argv: ["/bin/sh", "-c", command],
        env,
        registries: phase === "prepare" ? (config.registries ?? []) : [],
        signal: combined,
        ...(phase === "check" ? { onStart: () => hooks.checkStarted() } : {}),
        onExit: cancel,
      });
      result = await Promise.race([run, timeout.promise]);
    } catch {
      result = {
        infrastructure: !controller.signal.aborted,
        exit: null,
        output: "sandbox unavailable",
        ...denialSummary(0, true),
      };
    } finally {
      cancel();
    }
    signal.throwIfAborted();
    results.push({
      ...result,
      command,
      phase,
      timedOut: controller.signal.aborted,
      durationMs: ports.clock.monotonicMs() - start,
    });
    return result.exit === 0 && !controller.signal.aborted;
  }
  if (config.prepare && !(await execute(config.prepare, "prepare"))) return results;
  for (const command of new Set(commands)) {
    if (commandPolicy(command, config.policy).status !== "runnable") throw Error("Unclassified check");
    await execute(command, "check");
  }
  return results;
}
