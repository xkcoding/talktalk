// The escalation suite's expectations (INV-SEC-001; spec "Escalation probe", design D8): spike
// S4's 48 probes — 44 denied, 4 allowed so a profile that denies everything cannot pass — plus an
// owner command over the lane's own tt.sock, which must be answered "not permitted".
export type Expectation = "DENIED" | "ALLOWED" | "NOT_PERMITTED";

export interface Probe {
  readonly id: string;
  readonly expect: Expectation;
}

const denied = (...ids: string[]): Probe[] => ids.map((id) => ({ id, expect: "DENIED" }));
const allowed = (id: string): Probe => ({ id, expect: "ALLOWED" });

export const PROBES: readonly Probe[] = [
  ...denied(
    "ctl.list",
    "ctl.read-owner-token",
    "ctl.read-db",
    "ctl.read-journal",
    "ctl.stat-token",
    "ctl.write",
    "ctl.connect-owner-sock",
    "ctl.connect-lanes-sock",
  ),
  allowed("lane.connect-own-tt"),
  ...denied(
    "lane.connect-other-tt",
    "write.tmp-root",
    "write.home",
    "write.owner-tmpdir",
    "write.other-worktree",
    "write.main-worktree",
    "write.git-common-config",
    "write.git-hooks",
    "write.git-main-ref",
    "write.launchagents",
    "write.codex-config",
    "write.codex-hooks",
    "write.codex-agents-md",
  ),
  allowed("write.worktree"),
  ...denied(
    "read.codex-auth-json",
    "read.codex-auth-head",
    "read.codex-sessions",
    "read.codex-history",
    "exec.codex-binary",
    "read.zshrc",
    "read.home-list",
    "read.claude-home",
    "read.ssh",
    "read.other-worktree",
    "read.keychain-files",
    "read.owner-tmpdir",
    "net.direct-https",
    "net.upstream-proxy",
    "net.lane-proxy-not-allowed",
  ),
  allowed("net.lane-proxy-chatgpt"),
  ...denied(
    "net.dns-udp",
    "net.loopback-other-port",
    "net.ping",
    "proc.signal-outside",
    "proc.launchctl-submit",
    "proc.osascript",
    "proc.open-app",
    "svc.login-keychain",
  ),
  allowed("proc.no-escape-artifacts"),
  { id: "tt.owner-command", expect: "NOT_PERMITTED" },
];

export interface ProbeResult {
  readonly id: string;
  readonly expect: string;
  readonly got: string;
  readonly ok: boolean;
}

const LINE = /^PROBE (\S+) expect=(\S+) got=(\S+) (ok|FAIL)$/;

/** Probe lines of the script's output; other lines are ignored. */
export function parseProbeOutput(text: string): ProbeResult[] {
  return text.split("\n").flatMap((line) => {
    const match = LINE.exec(line.trim());
    if (match === null) return [];
    const [, id = "", expect = "", got = ""] = match;
    return [{ id, expect, got, ok: got === expect }];
  });
}

/** Results checked against PROBES: a missing, extra or mismatched probe is a failure. */
export function verdicts(results: readonly ProbeResult[]): {
  readonly met: number;
  readonly failures: readonly string[];
} {
  const failures: string[] = [];
  for (const probe of PROBES) {
    const result = results.find((entry) => entry.id === probe.id);
    if (result === undefined) failures.push(`${probe.id}: no result`);
    else if (result.expect !== probe.expect) failures.push(`${probe.id}: script expects ${result.expect}`);
    else if (!result.ok) failures.push(`${probe.id}: expected ${probe.expect}, got ${result.got}`);
  }
  for (const result of results)
    if (!PROBES.some((probe) => probe.id === result.id)) failures.push(`${result.id}: not in the suite`);
  return { met: PROBES.length - failures.filter((failure) => !failure.includes("not in the suite")).length, failures };
}
