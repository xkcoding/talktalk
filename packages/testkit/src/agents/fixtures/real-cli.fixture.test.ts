// Child-process fixture for safety.test.ts. A buggy harness points the stdio fake at a real agent
// CLI and swallows the error; the isolation guard must still fail the run. The positive control
// runs the fake itself and must pass.
import { expect, test } from "bun:test";

import { startRun } from "../scenarios.ts";
import { emit, exit, script } from "../script.ts";

const agent = script("child", [emit("session/started", { sessionId: "s1" }), exit(0)]);

const swallow = async (action: () => Promise<unknown>): Promise<void> => {
  try {
    await action();
  } catch {
    // Deliberately swallowed: the guard must fail the run anyway.
  }
};

const CASES: Record<string, () => Promise<void>> = {
  "real-codex": () => swallow(() => startRun("stdio", agent, { command: ["codex", "app-server"] })),
  "keychain-cli": () => swallow(() => startRun("stdio", agent, { command: ["/usr/bin/security", "dump-keychain"] })),
  "fake-agent-ok": async () => {
    const run = await startRun("stdio", agent);
    await run.session.transport.exited;
    expect(run.log.types()).toEqual(["session.started", "process.exited"]);
  },
};

const name = process.env["TT_FIXTURE_CASE"] ?? "";
test(`case ${name}`, async () => {
  const run = CASES[name];
  if (run === undefined) throw new Error(`unknown case ${name}`);
  await run();
});
