import fs from "node:fs";
import path from "node:path";

import type { Clock } from "../kernel/ports.ts";
import type { Redactor } from "../secrets/redaction.ts";

const defaults = { file: 5_000_000, total: 25_000_000, launchd: 5_000_000 };

// Resolve aliases above the app directory (e.g. macOS /var), retaining
// the last component for a no-follow check.
export function checkedLogDirectory(directory: string) {
  const resolved = path.join(fs.realpathSync(path.dirname(directory)), path.basename(directory));
  const dir = fs.lstatSync(resolved);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o022) throw new Error("unsafe_log");
  return resolved;
}

// A contender never opens the rotating core log. Limit its diagnostic on
// the already-open launchd descriptor, never truncate a redirected stderr.
export function logBeforeReady(directory: string, code: string, message?: string) {
  const line = JSON.stringify({ code, message: code === "already_running" ? message : undefined }) + "\n";
  try {
    const fd = process.stderr.fd;
    const output = fs.fstatSync(fd);
    if (output.isFile() && output.size + Buffer.byteLength(line) > defaults.launchd) {
      const expected = fs.lstatSync(path.join(checkedLogDirectory(directory), "launchd.log"), {
        throwIfNoEntry: false,
      });
      if (
        expected?.isFile() &&
        expected.dev === output.dev &&
        expected.ino === output.ino &&
        output.nlink === 1 &&
        output.uid === process.getuid?.()
      ) {
        fs.ftruncateSync(fd, 0);
        // A non-append descriptor can still be positioned at the old EOF.
        fs.writeSync(fd, line, 0, "utf8");
        return;
      }
    }
    fs.writeSync(fd, line);
  } catch {
    // A missing or unwritable stderr must not change the process exit decision.
  }
}

function size(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.()) throw new Error("unsafe_log");
  return stat.size;
}

export function openLog(input: string, clock: Clock, redactor: Redactor, caps = defaults) {
  fs.mkdirSync(input, { recursive: true, mode: 0o700 });
  const directory = checkedLogDirectory(input);
  const crash = path.join(directory, "launchd.log");
  if (size(crash) > caps.launchd) fs.truncateSync(crash, 0);
  const active = path.join(directory, "core.log");
  const archive = (n: number) => active + "." + n;
  const slots = Math.floor(caps.total / caps.file);
  if (slots < 1 || caps.file < 1) throw new Error("invalid_log_cap");
  for (const name of fs.readdirSync(directory)) {
    const index = /^core\.log\.([1-9]\d*)$/.exec(name)?.[1];
    if (index !== undefined && (Number(index) >= slots || size(archive(Number(index))) > caps.file))
      fs.unlinkSync(path.join(directory, name));
  }
  function rotate() {
    for (let i = slots - 1; i > 0; i--) {
      const source = i === 1 ? active : archive(i - 1);
      if (fs.existsSync(source)) fs.renameSync(source, archive(i));
    }
    if (slots === 1) fs.unlinkSync(active);
  }
  if (size(active) > caps.file) fs.truncateSync(active, 0);
  return (code: string, message?: string) => {
    const at = clock.now();
    let line = JSON.stringify({ at, code: "withheld" }) + "\n";
    try {
      const safe =
        JSON.stringify({
          at,
          code: redactor.text(code),
          message: message === undefined ? undefined : redactor.text(message),
        }) + "\n";
      if (Buffer.byteLength(safe) <= caps.file) line = safe;
    } catch {
      /* A rejected field never falls back to the original input. */
    }
    const bytes = Buffer.byteLength(line);
    if (bytes > caps.file) return;
    if (size(active) + bytes > caps.file) rotate();
    fs.appendFileSync(active, line, { mode: 0o600 });
  };
}
