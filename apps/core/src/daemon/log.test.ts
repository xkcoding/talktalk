import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fakePorts } from "../kernel/fakes.ts";
import { SECRET_CORPUS } from "../secrets/corpus.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { openLog } from "./log.ts";

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "logs-"));

test("launchd capped before first write and UTF-8 rotation respects both limits", () => {
  const dir = scratch(),
    crash = path.join(dir, "launchd.log");
  fs.writeFileSync(crash, "oversized");
  const ports = fakePorts(4);
  const log = openLog(dir, ports.clock, new Redactor(), { file: 120, total: 360, launchd: 5 });
  expect(fs.statSync(crash).size).toBe(0);
  for (let i = 0; i < 20; i++) {
    ports.time.advance(1);
    log("ready", "进程" + i);
  }
  expect(fs.readdirSync(dir).toSorted()).toEqual(["core.log", "core.log.1", "core.log.2", "launchd.log"]);
  let total = 0;
  for (const name of fs.readdirSync(dir)) {
    const bytes = fs.statSync(path.join(dir, name)).size;
    expect(bytes).toBeLessThanOrEqual(120);
    total += bytes;
  }
  expect(total).toBeLessThanOrEqual(360);
  expect(JSON.parse(fs.readFileSync(path.join(dir, "core.log"), "utf8"))).toEqual({
    at: ports.clock.now(),
    code: "ready",
    message: "进程19",
  });
});
test("INV-CRED-001 free text and owner token are redacted", () => {
  const dir = scratch(),
    redactor = new Redactor();
  const owner = "a3".repeat(32);
  const value = SecretValue.fromText(owner);
  redactor.register(value);
  value.dispose();
  const log = openLog(dir, fakePorts(1).clock, redactor);
  const sample = SECRET_CORPUS[0];
  log("failure", sample.text);
  log("failure", owner);
  const text = fs.readFileSync(path.join(dir, "core.log"), "utf8");
  expect(text).not.toContain(sample.secret);
  expect(text).not.toContain(owner);
  expect(text.match(/\[redacted\]/g)).toHaveLength(2);
});
