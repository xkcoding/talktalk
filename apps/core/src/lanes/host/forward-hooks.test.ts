import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { FAKE_AGENT_ENTRY } from "../testing/fake-agent.ts";
import { tempDir } from "../testing/support.ts";

const EOF_MARKER = '{"eof":true}\n';

test("INV-OUTBOX-002 --recv-log records stdin lines in order through EOF", async () => {
  const log = path.join(tempDir("receipts"), "received");
  fs.writeFileSync(log, "");
  const agent = Bun.spawn([process.execPath, FAKE_AGENT_ENTRY, "--recv-log", log], {
    stdio: ["pipe", "ignore", "ignore"],
    env: {},
  });
  const input = 'first\n{"cmd":"env"}\n';
  void agent.stdin.write(input);
  await agent.stdin.end();
  expect(await agent.exited).toBe(0);
  expect(fs.readFileSync(log, "utf8")).toBe(input + EOF_MARKER);
});
