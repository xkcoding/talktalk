// Isolation preload for every `bun test` run (bunfig.toml [test].preload).
//
// Temp HOME/TMPDIR, write guard on agent homes and ~/Library/Application Support, failing
// agent-CLI stand-ins, credential scrub, loopback-only network. A guard hit fails the whole
// run in the global afterAll, even if the code under test swallowed the thrown error.
import { afterAll } from "bun:test";
import os from "node:os";

import { installIsolation } from "./isolation/install.ts";
import { removeOwnRoot } from "./isolation/roots.ts";

const isolation = installIsolation();
Reflect.set(globalThis, Symbol.for("talktalk.isolation"), isolation);

let released = false;
const release = (): void => {
  if (released) return;
  released = true;
  if (isolation.log.read().length > 0) {
    process.exitCode = 1;
    return; // Keep the temp root for inspection.
  }
  removeOwnRoot(isolation.root); // kept whole while a nested run's root must be kept
};

// bun test (1.4) never emits process "exit" or "beforeExit", so the global afterAll removes the
// root, on the last of `--rerun-each` runs only (earlier runs still need it). With an unknown run
// count the root stays and a later run reaps it (isolation/roots.ts).
let afterAllRuns = 0;
afterAll(() => {
  afterAllRuns += 1;
  if (afterAllRuns === isolation.runs) release();
  const violations = isolation.log.read();
  if (violations.length > 0) {
    throw new Error(
      [
        `talktalk test guard: ${violations.length} isolation violation(s) during this run:`,
        ...violations.map((line) => `  - ${line.replace("\t", ": ")}`),
        "Fix the test; guards are never disabled. See docs/dev/README.md#test-rules.",
      ].join("\n"),
    );
  }
});

process.on("exit", release); // for runtimes that do emit it; release runs once
// Exit handlers do not run on a fatal signal: clean up, then die of the same signal. Dropping every
// listener first restores the default action, so another listener cannot keep the process alive.
// SIGKILL cannot be caught; the next run reaps that root (isolation/roots.ts).
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    release();
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    process.exit(128 + os.constants.signals[signal]); // only if the runtime did not terminate yet
  });
}
