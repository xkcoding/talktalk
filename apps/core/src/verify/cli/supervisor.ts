import type { EventEmitter } from "node:events";
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { systemPorts, type Scheduler } from "../../kernel/ports.ts";
import { processStart } from "../../lanes/records.ts";
import { checkBinding, checkCancellation, checkRestart } from "./observations.ts";

type Replay = Parameters<typeof checkRestart>[0];
type Core = { pid: number; control: string; socket: string; signal: AbortSignal };
// The live composition must supply owner-socket observations. Readiness is
// only a daemon barrier, never evidence that a turn or cancellation occurred.
export interface LiveSteps {
  hold(core: Core): Promise<Replay["before"]>;
  during(before: Replay["before"]): Promise<Replay["during"]>;
  reconnect(core: Core): Promise<Omit<Replay, "before" | "during">>;
  review(core: Core): Promise<Parameters<typeof checkBinding>[0]>;
  cancel(core: Core): Promise<Parameters<typeof checkCancellation>[0]>;
}
type Options = { entry: string; steps: LiveSteps; signals?: Pick<EventEmitter, "on" | "off">; scheduler?: Scheduler };
type Stop = "SIGINT" | "SIGTERM";
export function matchesChild(pid: number, start: string | undefined, inspect = processStart) {
  return Number.isSafeInteger(pid) && pid > 1 && !!start && inspect(pid) === start;
}
function launch(entry: string, root: string, signal: AbortSignal) {
  const control = join(root, "c"),
    home = join(root, "home"),
    tmp = join(root, "tmp");
  // Revalidate before every launch, including the restart against retained state.
  for (const dir of [root, control, home, tmp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (
      !stat.isDirectory() ||
      realpathSync(dir) !== dir ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o700
    )
      throw Error("unsafe private directory");
  }
  const ready = Promise.withResolvers<void>();
  if (!processStart(process.pid)) throw Error("cannot verify child identities");
  const child = Bun.spawn([process.execPath, entry, "serve"], {
    cwd: root,
    detached: true,
    env: { HOME: home, TMPDIR: tmp, TALKTALK_CONTROL_DIR: control, PATH: "/usr/bin:/bin", OPENSPEC_TELEMETRY: "0" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    ipc(message: unknown) {
      if (message && typeof message === "object" && "type" in message && message.type === "ready") ready.resolve();
    },
  });
  const pid = child.pid;
  const core = { pid, control, socket: join(control, "run/core.sock"), signal };
  const start = processStart(pid);
  let sent = false;
  return {
    core,
    ready: ready.promise,
    exited: child.exited,
    async stop(reason: Stop | "SIGKILL") {
      if (sent) return false;
      sent = true;
      if (child.exitCode !== null || child.signalCode || !matchesChild(pid, start)) return false;
      process.kill(pid, reason);
      const code = await child.exited;
      return reason === "SIGKILL" ? String(child.signalCode) === "SIGKILL" : code === 0;
    },
  };
}

type Verdict = ReturnType<typeof checkBinding>;
const failed = { pass: false, reason: "unverified" } as const;

export async function supervise(run: string, manifest: string, options: Options) {
  const { entry, steps, signals = process, scheduler = systemPorts().scheduler } = options;
  const id = basename(run);
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || !/^[a-f0-9]{64}$/.test(manifest))
    throw Error("invalid report identifiers");
  mkdirSync(dirname(run), { recursive: true, mode: 0o700 });
  mkdirSync(run, { mode: 0o700 });
  const report: {
    id: string;
    manifest: string;
    starts: number;
    binding: Verdict;
    restart: Verdict;
    cancellation: Verdict;
  } = {
    id,
    manifest,
    starts: 0,
    binding: failed,
    restart: failed,
    cancellation: failed,
  };
  const controller = new AbortController();
  const { signal } = controller;
  const stopped = Promise.withResolvers<void>();
  let forwarded: Stop | undefined;
  function interrupt(reason: Stop) {
    if (signal.aborted) return;
    forwarded = reason;
    controller.abort();
    stopped.resolve();
  }
  const ctrlC = () => interrupt("SIGINT"),
    terminate = () => interrupt("SIGTERM");
  signals.on("SIGINT", ctrlC);
  signals.on("SIGTERM", terminate);
  let current: ReturnType<typeof launch> | undefined;
  async function phase<T>(work: () => Promise<T>) {
    signal.throwIfAborted();
    const cancel = scheduler.after(120000, terminate);
    try {
      const parts = [stopped.promise.then(unavailable), work()];
      if (current) parts.push(current.exited.then(unavailable));
      const result = await Promise.race(parts);
      signal.throwIfAborted();
      return result;
    } finally {
      cancel();
    }
  }
  async function start(attempt: "a" | "b") {
    signal.throwIfAborted();
    current = launch(entry, join(run, attempt), signal);
    report.starts++;
    const child = current;
    await phase(() => child.ready);
    return child.core;
  }
  async function finish(reason: Stop | "SIGKILL") {
    const child = current;
    current = undefined;
    if (!child || !(await child.stop(reason))) unavailable();
  }
  try {
    const first = await start("a");
    const before = await phase(() => steps.hold(first));
    if (before.corePid !== first.pid || !before.bootId || !before.pending || !before.turn || before.completed !== false)
      unavailable();
    await finish("SIGKILL");
    const during = await phase(() => steps.during(before));
    for (const key of ["host", "agent"] as const)
      if (before[key].pid !== during[key].pid || !during[key].start || before[key].start !== during[key].start)
        unavailable();
    const second = await start("a");
    const replay = await phase(() => steps.reconnect(second));
    if (replay.after.corePid !== second.pid) unavailable();
    report.restart = checkRestart({ ...replay, before, during });
    if (!report.restart.pass) unavailable();
    report.binding = checkBinding(await phase(() => steps.review(second)));
    if (!report.binding.pass) unavailable();
    await finish("SIGTERM");
    const other = await start("b");
    const cancellation = checkCancellation(await phase(() => steps.cancel(other)));
    await finish("SIGTERM");
    signal.throwIfAborted();
    report.cancellation = cancellation;
    return cancellation.pass;
  } catch {
    return false;
  } finally {
    controller.abort();
    try {
      if (current) await finish(forwarded ?? "SIGTERM");
    } finally {
      signals.off("SIGINT", ctrlC);
      signals.off("SIGTERM", terminate);
      writeFileSync(join(run, "report.json"), JSON.stringify(report) + "\n", { flag: "wx", mode: 0o600, flush: true });
    }
  }
}

function unavailable(): never {
  throw Error("unverified phase");
}
