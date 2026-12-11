import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

// A separate native process exercises the actual Bun runtime. The parent retains all
// isolation guards and supplies the scrubbed environment and a checkout-local root.
const probe = new URL("./testing/native.ts", import.meta.url).pathname;

test.each(["server", "cleanup"])("INV-TRANSPORT-001 native Unix %s acceptance", async (scenario) => {
  const root = mkdtempSync(path.join(process.cwd(), ".transport-"));
  chmodSync(root, 0o700);
  const child = Bun.spawn({
    cmd: [process.execPath, probe, root, scenario],
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    expect(stdout.trim()).toBe("native-check: PASS");
  } finally {
    child.kill();
    await child.exited;
    rmSync(root, { recursive: true, force: true });
  }
});
