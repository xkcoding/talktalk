// The agent process as the lane host sees it: stdio plus exit status. The launcher is a port so the
// host's logic can be tested with stdio fake agents; production launches only through the
// sandboxed launcher (profile/launch.ts), which the lane-host entry composes unconditionally.

export type ExitStatus = { readonly code: number | null; readonly signal: string | null };

export interface AgentProcess {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  /** Throw only before accepting input. A rejected flush leaves delivery uncertain. */
  write(text: string): void | { readonly flushed: Promise<number> };
  readonly exited: Promise<ExitStatus>;
}

export interface AgentLauncher {
  /** Starts one agent process; throws `LaunchError` when it cannot be started. */
  launch(connEpoch: number): AgentProcess;
}

export class LaunchError extends Error {
  readonly reason: string;
  constructor(reason: string, detail?: string) {
    super(detail === undefined ? `agent_start_failed: ${reason}` : `agent_start_failed: ${reason}: ${detail}`);
    this.name = "LaunchError";
    this.reason = reason;
  }
}

export interface SpawnSpec {
  /** Executable and arguments as separate argv elements; never a shell string. */
  readonly argv: readonly string[];
  /** The complete environment; nothing is inherited from the lane host. */
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/** Spawns `spec` with piped stdio in the lane host's session (descendants inherit its sandbox). */
export function spawnAgent(spec: SpawnSpec): AgentProcess {
  const [command, ...args] = spec.argv;
  if (command === undefined) throw new LaunchError("empty_argv");
  let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn([command, ...args], {
      cwd: spec.cwd,
      env: { ...spec.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (error) {
    throw new LaunchError("spawn_failed", error instanceof Error ? error.message : String(error));
  }
  const stdin = proc.stdin;
  let open = true;
  const exited = proc.exited.then((code): ExitStatus => {
    open = false;
    return proc.signalCode === null ? { code, signal: null } : { code: null, signal: String(proc.signalCode) };
  });
  return {
    pid: proc.pid,
    stdout: proc.stdout,
    stderr: proc.stderr,
    write(text) {
      if (!open) throw new Error("agent stdin is closed");
      const written = stdin.write(text);
      try {
        const flushed = typeof written === "number" ? stdin.flush() : written.then(() => stdin.flush());
        return typeof flushed === "number" ? undefined : { flushed };
      } catch (error) {
        // Even a synchronous flush error occurs after write accepted the input.
        return { flushed: Promise.reject(error) };
      }
    },
    exited,
  };
}
