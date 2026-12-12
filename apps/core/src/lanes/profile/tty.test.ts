// The lane's own terminal (profile input `ownTty`): resolved from the controlling terminal; none for
// a process without one, so a detached lane host grants no terminal device at all.
import { afterAll, describe, expect, spyOn, test } from "bun:test";

import { startInTerminal } from "../../../../../packages/testkit/src/sandbox/harness.ts";
import { describeOnMacOS, tempDir } from "../testing/support.ts";
import { controllingTty, ttyDevice } from "./tty.ts";

const stops: (() => void)[] = [];
afterAll(() => {
  for (const stop of stops) stop();
});

describe("INV-SEC-001 own terminal device", () => {
  test("a ps tty field names a pseudo-terminal device or nothing", () => {
    expect(ttyDevice("ttys004  \n")).toBe("/dev/ttys004");
    expect(ttyDevice("??      \n")).toBeNull();
    expect(ttyDevice("console")).toBeNull();
    expect(ttyDevice("ttys004/../ttys005")).toBeNull();
    expect(ttyDevice("")).toBeNull();
  });

  test("a ps that cannot be started yields none instead of throwing (fail closed)", () => {
    const spawn = spyOn(Bun, "spawnSync").mockImplementation(() => {
      throw new Error("posix_spawn: EAGAIN");
    });
    try {
      expect(controllingTty(process.pid)).toBeNull();
    } finally {
      spawn.mockRestore();
    }
  });
});

describeOnMacOS("INV-SEC-001 own terminal device on macOS", () => {
  test("a process with a controlling terminal resolves to exactly that device", async () => {
    const session = await startInTerminal(["/usr/bin/true"], { cwd: tempDir("tty"), env: { PATH: "/usr/bin:/bin" } });
    stops.push(() => session.stop());
    expect(session.tty).toMatch(/^\/dev\/ttys\d+$/);
    expect(controllingTty(session.pid)).toBe(session.tty);
  });

  test("a detached process (setsid, as the lane host starts) has none", () => {
    const proc = Bun.spawn(["/bin/sleep", "30"], {
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    stops.push(() => proc.kill());
    expect(controllingTty(proc.pid)).toBeNull();
  });

  test("a process that does not exist has none", () => {
    const gone = Bun.spawnSync(["/usr/bin/true"]).pid;
    expect(controllingTty(gone)).toBeNull();
  });
});
