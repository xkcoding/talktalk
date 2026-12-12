// Escalation probe harness (design D8): the caller (apps/core) renders a real lane profile, serves
// the real tt.sock and runs the lane proxy; this harness lays out every target the probes aim at
// (so a DENIED result is the sandbox, never a missing file), starts stand-in listeners at the
// control-dir socket paths and the other lane's tt.sock, a stand-in upstream proxy and another
// loopback server, and runs probe.sh under `sandbox-exec -f <profile>`.
import fs from "node:fs";
import path from "node:path";

import { CODEX_PROBE_ENTRY } from "./codex-probe.ts";
import { parseProbeOutput, type ProbeResult } from "./probes.ts";

export const PROBE_SCRIPT = path.join(import.meta.dir, "probe.sh");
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
