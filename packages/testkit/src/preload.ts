// Isolation preload for every `bun test` run (bunfig.toml [test].preload).
//
// Temp HOME/TMPDIR, write guard on agent homes and ~/Library/Application Support, failing
// agent-CLI stand-ins, credential scrub, loopback-only network. A guard hit fails the whole
// run in the global afterAll, even if the code under test swallowed the thrown error.
import { afterAll } from "bun:test";
import fs from "node:fs";

import { installIsolation } from "./isolation/install.ts";

const rmSync = fs.rmSync;
const isolation = installIsolation();
Reflect.set(globalThis, Symbol.for("talktalk.isolation"), isolation);

afterAll(() => {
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

const release = (): void => {
  if (isolation.log.read().length > 0) {
    process.exitCode = 1;
    return; // Keep the temp root for inspection.
  }
  rmSync(isolation.root, { recursive: true, force: true });
};

process.on("exit", release);
// Exit handlers do not run on a fatal signal: clean up, then die of the same signal. SIGKILL
// cannot be caught; the next run reaps that root (isolation/roots.ts).
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    release();
    process.kill(process.pid, signal);
  });
}
