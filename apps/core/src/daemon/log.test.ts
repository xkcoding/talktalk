import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fakePorts } from "../kernel/fakes.ts";
import { SECRET_CORPUS } from "../secrets/corpus.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { acquire } from "./instance.ts";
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

test("a lock loser bounds launchd.log without touching the serving core's log", () => {
  const root = fs.realpathSync(scratch());
  const dir = path.join(root, "Library/Logs/talktalk");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const holder = acquire(root);
  if ("running" in holder) throw new Error("expected fixture lock");
  const file = path.join(dir, "launchd.log");
  const active = path.join(dir, "core.log");
  fs.writeFileSync(active, "serving");
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.ftruncateSync(fd, 4_999_999);
    const script = `
      import {serve} from "${import.meta.resolveSync("./serve.ts")}";
      const root=process.argv.at(-1);
      process.exit(await serve(root,[],"0.1.0",root));
    `;
    for (let i = 0; i < 2; i++) {
      const child = Bun.spawnSync([process.execPath, "-e", script, root], { env: { ...process.env }, stderr: fd });
      expect(child.exitCode).toBe(1);
      expect(fs.statSync(file).size).toBeLessThanOrEqual(5_000_000);
    }
    expect(fs.readFileSync(file, "utf8")).toContain(String(process.pid));
    expect(fs.readFileSync(active, "utf8")).toBe("serving");
    // A renamed or redirected file is no longer the launchd destination.
    fs.renameSync(file, path.join(dir, "redirected"));
    fs.writeFileSync(file, "replacement");
    fs.ftruncateSync(fd, 5_000_000);
    const other = Bun.spawnSync([process.execPath, "-e", script, root], { env: { ...process.env }, stderr: fd });
    expect(other.exitCode).toBe(1);
    expect(fs.fstatSync(fd).size).toBeGreaterThan(5_000_000);
    expect(fs.readFileSync(file, "utf8")).toBe("replacement");
  } finally {
    fs.closeSync(fd);
    holder.close();
  }
});
