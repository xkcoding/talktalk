// Isolation preload for every `bun test` run (bunfig.toml [test].preload).
//
// Temp HOME/TMPDIR, write guard on agent homes and ~/Library/Application Support, failing
// agent-CLI stand-ins, credential scrub, loopback-only network. A guard hit fails the whole
// run in the global afterAll, even if the code under test swallowed the thrown error.
//
// The run never removes its own root: a later run reaps it once this process is gone, unless it
// recorded violations (kept for inspection). See isolation/roots.ts.
import { afterAll } from "bun:test";

import { installIsolation } from "./isolation/install.ts";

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
