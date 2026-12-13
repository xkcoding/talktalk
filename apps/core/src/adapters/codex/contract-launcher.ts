import path from "node:path";

// C7 grants no device on lookup failure. This one reviewed plan additionally
// needs positive evidence that the host has no controlling terminal.
export function requireDetached(): void {
  try {
    const ps = Bun.spawnSync(["/bin/ps", "-o", "tty=", "-p", String(process.pid)], {
      env: { PATH: "/usr/bin:/bin" },
      stdout: "pipe",
      stderr: "ignore",
    });
    if (process.platform === "darwin" && ps.exitCode === 0 && ps.stdout.toString().trim() === "??") return;
  } catch {
    // Unavailable process metadata cannot establish detachment.
  }
  throw new Error("contract_detachment_unverified");
}

async function relay(stream: ReadableStream<Uint8Array>, output: NodeJS.WriteStream) {
  for await (const chunk of stream) output.write(chunk);
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || (mode !== "--check" && mode !== "--run")) throw new Error("launcher_usage");
  const entry = path.join(import.meta.dir, mode === "--check" ? "run-plan.ts" : "contract-runner.ts");
  const child = Bun.spawn([process.execPath, entry, "--check"], {
    detached: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let interrupted = 0;
  const stop = (signal: "SIGINT" | "SIGTERM") => {
    if (interrupted) return;
    interrupted = signal === "SIGINT" ? 130 : 143;
    child.kill(signal);
  };
  const interrupt = () => stop("SIGINT");
  const terminate = () => stop("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  process.on("SIGHUP", terminate);
  try {
    const [code] = await Promise.all([
      child.exited,
      relay(child.stdout, process.stdout),
      relay(child.stderr, process.stderr),
    ]);
    process.exitCode = interrupted || code;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    process.off("SIGHUP", terminate);
  }
}
