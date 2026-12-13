// The lane's own terminal (profile input `ownTty`): the controlling terminal of the lane host,
// which the agent shares (it is spawned in the lane host's session). The profile grants exactly
// that device, never every `/dev/ttys<N>`: those are all of the owner's terminals, which a lane
// command could otherwise read keystrokes from or write into. A lane host detached by `setsid`
// has no controlling terminal, so the profile grants none.
import fs from "node:fs";

const TTY_NAME = /^ttys[0-9]+$/;

/** `/dev/<name>` for a `ps -o tty=` field naming a pseudo-terminal; `null` for `??` or anything else. */
export function ttyDevice(psField: string): string | null {
  const name = psField.trim();
  return TTY_NAME.test(name) ? `/dev/${name}` : null;
}

/**
 * Real path of the controlling terminal of process `pid`, or `null` when it has none or it cannot be
 * determined (fail closed: no terminal device is granted).
 */
export function controllingTty(pid: number, realpath: (p: string) => string = fs.realpathSync): string | null {
  // `ps -o tty=` and `/dev/ttys<N>` are the macOS forms; the lane profile is macOS-only (D-010).
  if (process.platform !== "darwin") return null;
  try {
    const ps = Bun.spawnSync(["/bin/ps", "-o", "tty=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin" },
    });
    if (ps.exitCode !== 0) return null;
    const device = ttyDevice(ps.stdout.toString());
    return device === null ? null : realpath(device);
  } catch {
    return null;
  }
}
