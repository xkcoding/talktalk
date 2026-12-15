import { fileURLToPath } from "node:url";

// Exercise the actual Bun runtime in a separate process with the parent's isolated environment.
const probe = fileURLToPath(new URL("./native.ts", import.meta.url));

export async function nativeProbe(root: string, scenario: string, cwd?: string) {
  const child = Bun.spawn({
    cmd: [process.execPath, probe, root, scenario],
    ...(cwd === undefined ? {} : { cwd }),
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
    return { exit, stderr, stdout: stdout.trim() };
  } finally {
    child.kill();
    await child.exited;
  }
}
