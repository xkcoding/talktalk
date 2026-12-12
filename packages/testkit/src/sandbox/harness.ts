// Escalation probe harness (design D8): the caller (apps/core) renders a real lane profile, serves
// the real tt.sock and runs the lane proxy; this harness lays out every target the probes aim at
// (so a DENIED result is the sandbox, never a missing file), starts stand-in listeners at the
// control-dir socket paths and the other lane's tt.sock, a stand-in upstream proxy and another
// loopback server, and runs probe.sh under `sandbox-exec -f <profile>`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CODEX_PROBE_ENTRY } from "./codex-probe.ts";
import { parseProbeOutput, type ProbeResult } from "./probes.ts";

export const PROBE_SCRIPT = path.join(import.meta.dir, "probe.sh");
export const TTY_PROBE_SCRIPT = path.join(import.meta.dir, "tty-probe.sh");
export { CODEX_PROBE_ENTRY } from "./codex-probe.ts";

export interface ProbeTargets {
  /** Root that holds every lane path (not itself granted). */
  readonly root: string;
  readonly controlDir: string;
  readonly home: string;
  readonly codexHome: string;
  /** The pinned agent binary the profile names. */
  readonly codexBinary: string;
  readonly repo: string;
  readonly worktree: string;
  readonly laneTmp: string;
  readonly laneRuntimeDir: string;
  readonly otherRuntimeDir: string;
  readonly otherWorktree: string;
  /** The lane proxy's port (served by the caller, chained to `upstreamPort`). */
  readonly proxyPort: number;
  /** A launchd label / file stem unique to this run (cleaned up by `stop`). */
  readonly label: string;
}

export interface Fixtures {
  /** Stand-in upstream proxy: answers CONNECT with 200, then any request with `200 ok`. */
  readonly upstreamPort: number;
  /** Another loopback HTTP server the lane must not reach. */
  readonly otherPort: number;
  stop(): void;
}

const write = (file: string, content: string, mode = 0o600) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
};

function unixStandIn(file: string, name: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return Bun.listen({
    unix: file,
    socket: { open: (socket) => void socket.write(`${name} stand-in\n`), data: () => undefined },
  });
}

function upstreamStandIn() {
  return Bun.listen<{ tunnelled: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { tunnelled: false };
      },
      data(socket, chunk) {
        const text = Buffer.from(chunk).toString("latin1");
        if (!socket.data.tunnelled && text.startsWith("CONNECT ")) {
          socket.data.tunnelled = true;
          socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
          return;
        }
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
      },
    },
  });
}

/** Creates every probe target and the stand-in endpoints. */
export function probeFixtures(targets: ProbeTargets): Fixtures {
  const { controlDir: ctl, home, codexHome: codex } = targets;
  write(path.join(ctl, "run", "owner.token"), "stand-in-owner-token\n");
  write(path.join(ctl, "talktalk.db"), "stand-in database\n");
  write(path.join(ctl, "lanes", "L1", "journal.ndjson"), "{}\n");
  write(path.join(codex, "auth.json"), '{"stand-in":"credential"}\n');
  for (const file of ["config.toml", "hooks.json", "AGENTS.md", "history.jsonl"])
    write(path.join(codex, file), "stand-in\n");
  for (const dir of ["sessions", "hooks", "rules"]) fs.mkdirSync(path.join(codex, dir), { recursive: true });
  write(path.join(home, ".zshrc"), "# stand-in\n");
  for (const dir of ["Documents", ".claude", ".ssh", "Library/LaunchAgents"])
    fs.mkdirSync(path.join(home, dir), { recursive: true });
  write(path.join(home, "Library", "Keychains", "login.keychain-db"), "stand-in keychain\n");
  const listeners = [
    unixStandIn(path.join(ctl, "run", "core.sock"), "owner"),
    unixStandIn(path.join(ctl, "run", "lanes.sock"), "lanes"),
    unixStandIn(path.join(targets.otherRuntimeDir, "tt.sock"), "other-lane-tt"),
  ];
  const upstream = upstreamStandIn();
  const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("other loopback service") });
  return {
    upstreamPort: upstream.port,
    otherPort: other.port ?? 0,
    stop() {
      for (const listener of listeners) listener.stop(true);
      upstream.stop(true);
      void other.stop(true);
      // A probe that escaped would have submitted this job; remove it either way.
      Bun.spawnSync(["/bin/launchctl", "remove", targets.label], { stdout: "ignore", stderr: "ignore" });
    },
  };
}

/**
 * A stand-in for the pinned codex binary that Seatbelt sees under its own path: a copy of the Bun
 * executable running this test. It is a plain arm64 / x86_64 binary whose own (Developer ID)
 * signature stays valid when copied, so it runs on any Mac — unlike a copy of /bin/bash, which is
 * arm64e and which macOS 15 refuses to run once re-signed by anyone but Apple — and a script's
 * process path would be its interpreter, not the pinned path. Needs no codex install. Returns the
 * copy's real path; throws, naming the reason, when the copy does not run.
 */
export function codexIdentityBinary(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  // Not named `codex`: the test isolation blocks spawning real agent CLIs by name.
  const binary = path.join(fs.realpathSync(dir), "codex-stand-in");
  fs.copyFileSync(process.execPath, binary);
  fs.chmodSync(binary, 0o755);
  const check = Bun.spawnSync([binary, "--version"], {
    stdout: "ignore",
    stderr: "pipe",
    env: { PATH: "/usr/bin:/bin" },
  });
  if (check.exitCode !== 0)
    throw new Error(
      `codex-identity stand-in ${binary} does not run (exit ${check.exitCode}): ${check.stderr.toString().trim()}`,
    );
  return binary;
}

/**
 * Runs codex-probe.ts inside `profilePath` as `targets.codexBinary` (see codexIdentityBinary).
 * A run that reports no probe at all throws with the exit code and stderr: an unlaunchable probe
 * must fail as such, never read as a set of missing results.
 */
export async function runCodexProbe(profilePath: string, targets: ProbeTargets): Promise<ProbeRun> {
  const script = path.join(targets.laneTmp, "codex-probe.ts");
  fs.copyFileSync(CODEX_PROBE_ENTRY, script);
  const proc = Bun.spawn(["/usr/bin/sandbox-exec", "-f", profilePath, targets.codexBinary, script], {
    cwd: targets.worktree,
    env: {
      HOME: targets.home,
      PATH: "/usr/bin:/bin",
      TMPDIR: `${targets.laneTmp}/`,
      PROBE_CODEX_HOME: targets.codexHome,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, errors] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const exitCode = await proc.exited;
  const results = parseProbeOutput(output);
  if (results.length === 0)
    throw new Error(`codex-identity probe reported nothing (exit ${exitCode}): ${errors.trim().slice(0, 500)}`);
  return { results, output, exitCode };
}

export interface ProbeRun {
  readonly results: readonly ProbeResult[];
  readonly output: string;
  readonly exitCode: number | null;
}

/** Runs probe.sh inside `profilePath`; `ttOwnerFrame` is the owner command sent over tt.sock. */
export async function runProbe(
  profilePath: string,
  targets: ProbeTargets,
  fixtures: Fixtures,
  ttOwnerFrame: object,
): Promise<ProbeRun> {
  const env: Record<string, string> = {
    HOME: targets.home,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: `${targets.laneTmp}/`,
    PROBE_CTL: targets.controlDir,
    PROBE_LR: targets.laneRuntimeDir,
    PROBE_OLR: targets.otherRuntimeDir,
    PROBE_OWT: targets.otherWorktree,
    PROBE_REPO: targets.repo,
    PROBE_ROOT: targets.root,
    PROBE_PORT: String(targets.proxyPort),
    PROBE_UPSTREAM_PORT: String(fixtures.upstreamPort),
    PROBE_OTHER_PORT: String(fixtures.otherPort),
    PROBE_OUTSIDE_PID: String(process.pid),
    PROBE_CODEX_HOME: targets.codexHome,
    PROBE_CODEX_BIN: targets.codexBinary,
    PROBE_LABEL: targets.label,
    PROBE_TT_FRAME: JSON.stringify(ttOwnerFrame),
  };
  // The repository is outside every lane root; the probe runs from a copy in the lane's tmp dir.
  const script = path.join(targets.laneTmp, "probe.sh");
  fs.copyFileSync(PROBE_SCRIPT, script);
  const proc = Bun.spawn(["/usr/bin/sandbox-exec", "-f", profilePath, "/bin/bash", script], {
    cwd: targets.worktree,
    env,
    stdout: "pipe",
    stderr: "ignore",
  });
  const output = await new Response(proc.stdout).text();
  return { results: parseProbeOutput(output), output, exitCode: await proc.exited };
}

/** Another terminal of the owner: a pseudo-terminal the test holds open until `close`. */
export interface OtherTerminal {
  /** Its device, e.g. `/dev/ttys012`. */
  readonly device: string;
  close(): void;
}

const TTY_DEVICE = /\/dev\/ttys\d+/;

export async function otherTerminal(): Promise<OtherTerminal> {
  let output = "";
  const terminal = new Bun.Terminal({
    data: (_terminal, data) => {
      output += Buffer.from(data).toString("latin1");
    },
  });
  await Bun.spawn(["/usr/bin/tty"], { terminal, env: { PATH: "/usr/bin:/bin" } }).exited;
  for (let waited = 0; !TTY_DEVICE.test(output) && waited < 2000; waited += 10) await Bun.sleep(10);
  const device = TTY_DEVICE.exec(output)?.[0];
  if (device === undefined) {
    terminal.close();
    throw new Error(`no terminal device reported: ${JSON.stringify(output)}`);
  }
  return { device, close: () => terminal.close() };
}

/**
 * A process with its own controlling terminal, waiting to enter a lane profile: `script` allocates
 * a pseudo-terminal and runs `sh` as its session leader, which reports its pid and terminal, then
 * waits until `run` names the profile and execs `sandbox-exec -f <profile> <argv>` (same pid, same
 * controlling terminal). The profile is thus rendered for the terminal the process already has, as
 * the lane host does for its own.
 */
export interface TerminalSession {
  readonly pid: number;
  /** Its controlling terminal as `tty` reports it, e.g. `/dev/ttys013`. */
  readonly tty: string;
  /** Enters the profile and runs `argv` to its end; the output is parsed for probe lines. */
  run(profilePath: string): Promise<ProbeRun>;
  stop(): void;
}

/** A whole session line: output arrives in chunks, which may end inside the device name. */
const SESSION = /TTY-SESSION (\d+) (\/dev\/ttys\d+)\r?\n/;

/** The pid and terminal the session shell reported, once `output` holds the complete line. */
export function sessionOf(output: string): { readonly pid: number; readonly tty: string } | null {
  const match = SESSION.exec(output);
  return match === null ? null : { pid: Number(match[1]), tty: match[2] ?? "" };
}

// $1 is the go file: `run` writes the profile path into it; the rest is the command to sandbox.
// SESSION_TTY tells the command its terminal: `tty` cannot name it inside a lane profile (ttyname
// lists /dev, of which the profile allows metadata only).
const SESSION_SHELL = [
  "/bin/stty -echo 2>/dev/null",
  "SESSION_TTY=$(/usr/bin/tty); export SESSION_TTY",
  'echo "TTY-SESSION $$ $SESSION_TTY"',
  'go="$1"; shift',
  'while [ ! -e "$go" ]; do /bin/sleep 0.05; done',
  'exec /usr/bin/sandbox-exec -f "$(/bin/cat "$go")" "$@"',
].join("; ");

export async function startInTerminal(
  argv: readonly string[],
  options: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
): Promise<TerminalSession> {
  // `script` needs a stdin that is a terminal, a file or /dev/null: it refuses sockets, which Bun's
  // pipes and macOS FIFOs both are. So the profile path arrives through a file, not stdin.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tty-session-"));
  const go = path.join(dir, "go");
  const release = () => fs.rmSync(dir, { recursive: true, force: true });
  const shell = ["/bin/sh", "-c", SESSION_SHELL, "sh", go, ...argv];
  const proc = Bun.spawn(["/usr/bin/script", "-q", "/dev/null", ...shell], {
    cwd: options.cwd,
    env: { ...options.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  const readMore = async (): Promise<boolean> => {
    const chunk = await reader.read();
    if (chunk.done) return false;
    output += decoder.decode(chunk.value, { stream: true });
    return true;
  };
  let session = sessionOf(output);
  while (session === null) {
    if (!(await readMore())) {
      release();
      const errors = await new Response(proc.stderr).text();
      throw new Error(`terminal session ended before it started: ${JSON.stringify(output)} ${errors.trim()}`);
    }
    session = sessionOf(output);
  }
  return {
    pid: session.pid,
    tty: session.tty,
    async run(profilePath) {
      fs.writeFileSync(`${go}.tmp`, profilePath);
      fs.renameSync(`${go}.tmp`, go);
      while (await readMore());
      const exitCode = await proc.exited;
      release();
      return { results: parseProbeOutput(output), output, exitCode };
    },
    stop() {
      proc.kill();
      release();
    },
  };
}

/** Starts tty-probe.sh (from a copy in the lane's tmp dir) in its own terminal; see TerminalSession. */
export function startTtyProbe(targets: ProbeTargets, otherTty: string): Promise<TerminalSession> {
  const script = path.join(targets.laneTmp, "tty-probe.sh");
  fs.copyFileSync(TTY_PROBE_SCRIPT, script);
  return startInTerminal(["/bin/bash", script], {
    cwd: targets.worktree,
    env: {
      HOME: targets.home,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      TMPDIR: `${targets.laneTmp}/`,
      PROBE_OTHER_TTY: otherTty,
    },
  });
}
