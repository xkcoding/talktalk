import { expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { describeOnMacOS } from "../../lanes/testing/support.ts";
import { requireDetached } from "./contract-launcher.ts";
import { contractScratch } from "./contract-scratch.test.ts";

test("a failed ps cannot certify the detached contract profile", () => {
  const probe = spyOn(Bun, "spawnSync").mockImplementation(() => {
    throw new Error("ps unavailable");
  });
  try {
    expect(requireDetached).toThrow("contract_detachment_unverified");
  } finally {
    probe.mockRestore();
  }
});

// Copy only the supervisor. Neither production entry point is present in the fixture.
async function fixture(run: (launcher: string) => Promise<void>) {
  const root = contractScratch(".supervisor-");
  try {
    const launcher = path.join(root, "contract-launcher.ts");
    fs.copyFileSync(path.join(import.meta.dir, "contract-launcher.ts"), launcher);
    fs.writeFileSync(
      path.join(root, "run-plan.ts"),
      `
      import { requireDetached } from "./contract-launcher.ts";
      requireDetached();
      const tty = Bun.spawnSync(["/bin/ps","-o","tty=","-p",String(process.pid)]);
      console.log("check", process.argv.slice(2).join(","), tty.stdout.toString().trim(), !!process.stdout.isTTY);
    `,
    );
    fs.writeFileSync(
      path.join(root, "contract-runner.ts"),
      `
      import { requireDetached } from "./contract-launcher.ts";
      if (process.platform === "darwin") requireDetached();
      const timeout = setTimeout(() => process.exit(3), 5000);
      for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
        clearTimeout(timeout);
        console.error("closed", signal);
      });
      console.log("ready", process.argv.slice(2).join(","), !!process.stdout.isTTY);
    `,
    );
    await run(launcher);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describeOnMacOS("contract supervisor", () => {
  test("plan verification leaves the supervisor's controlling terminal", async () => {
    await fixture(async (launcher) => {
      const child = Bun.spawn(["/usr/bin/script", "-q", "/dev/null", process.execPath, launcher, "--check"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await new Response(child.stdout).text()).toContain("check --check ?? false");
      expect(await child.exited).toBe(0);
    });
  });
});

test.each(["SIGINT", "SIGTERM"] as const)("supervisor forwards %s once and waits for cleanup", async (signal) => {
  await fixture(async (launcher) => {
    const child = Bun.spawn([process.execPath, launcher, "--run"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();
    try {
      const ready = await reader.read();
      expect(new TextDecoder().decode(ready.value).trim()).toBe("ready --check false");
      child.kill(signal);
      expect((await new Response(child.stderr).text()).trim()).toBe(`closed ${signal}`);
      expect(await child.exited).toBe(signal === "SIGINT" ? 130 : 143);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });
});

test("supervisor preserves a plan refusal", async () => {
  await fixture(async (launcher) => {
    fs.writeFileSync(path.join(path.dirname(launcher), "run-plan.ts"), "process.exitCode = 23;");
    const result = Bun.spawnSync([process.execPath, launcher, "--check"]);
    expect(result.exitCode).toBe(23);
  });
});

test("supervisor refuses other modes and extra arguments", async () => {
  await fixture(async (launcher) => {
    for (const args of [["--record"], ["--run", "--record"]]) {
      const child = Bun.spawnSync([process.execPath, launcher, ...args]);
      expect(child.exitCode).not.toBe(0);
      expect(child.stdout.toString()).toBe("");
    }
  });
});
