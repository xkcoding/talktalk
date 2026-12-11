// A daemonizing helper for the lane membership tests (the intermediate of a double fork): it starts
// `/bin/sleep` in a new session (`detached`: setsid), with stdio closed, prints its pid, and exits
// when its stdin closes or receives a line, leaving the sleeper re-parented to launchd in its own
// session and process group, linked to the lane by no live parent, group or session.

/** Path of this entrypoint, for the fake agent's spawn. */
export const DAEMON_ENTRY = import.meta.path;

async function main(): Promise<void> {
  const sleeper = Bun.spawn(["/bin/sleep", "600"], { detached: true, stdio: ["ignore", "ignore", "ignore"], env: {} });
  sleeper.unref();
  process.stdout.write(`${sleeper.pid}\n`);
  for await (const chunk of Bun.stdin.stream()) if (chunk.length > 0) break;
  process.exit(0);
}

if (import.meta.main) await main();
