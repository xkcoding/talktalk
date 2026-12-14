import { dlopen, read } from "bun:ffi";
import { spawnSync } from "node:child_process";
import fs, { constants as flags } from "node:fs";
import net from "node:net";
import path from "node:path";

import { type BindAuthority } from "../transport/bind.ts";

const darwin = process.platform === "darwin";
function tryLock(fd: number) {
  const errno = darwin ? "__error" : "__errno_location";
  const lib = dlopen(darwin ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    flock: { args: ["i32", "i32"], returns: "i32" },
    [errno]: { args: [], returns: "ptr" },
  });
  try {
    const location = lib.symbols[errno]?.();
    if (!location) throw new Error("errno_failed");
    if (lib.symbols.flock(fd, 2 | 4) === 0) return true; // LOCK_EX | LOCK_NB
    if (read.i32(location, 0) !== (darwin ? 35 : 11)) throw new Error("flock_failed");
    return false;
  } finally {
    lib.close();
  }
}

function refused(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(file);
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error) => resolve("code" in error && error.code === "ECONNREFUSED"));
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

export interface Instance extends BindAuthority {
  remember(): void;
  close(): void;
}

export function acquire(root: string): Instance | { running: number | null } {
  const run = path.join(root, "run");
  const file = path.join(run, "core.sock");
  const stamp = path.join(run, "core.identity");
  for (const dir of [root, run]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const s = fs.lstatSync(dir);
    if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o700 || fs.realpathSync(dir) !== dir)
      throw new Error("unsafe_directory");
  }
  const lock = path.join(run, "core.lock");
  const fd = fs.openSync(lock, flags.O_NOFOLLOW | flags.O_RDWR | flags.O_CREAT, 0o600);
  let held = false;
  try {
    const meta = fs.fstatSync(fd);
    if (!meta.isFile() || meta.nlink !== 1 || meta.uid !== process.getuid?.() || (meta.mode & 0o7777) !== 0o600)
      throw new Error("unsafe_lock");
    if (!tryLock(fd)) {
      const pid = Number(fs.readFileSync(fd, "utf8"));
      return { running: Number.isSafeInteger(pid) && pid > 0 ? pid : null };
    }
    fs.writeSync(fd, String(process.pid).padEnd(16), 0, "utf8");
    held = true;
    return {
      owns: (target) => held && target === file,
      remember() {
        if (!held) throw new Error("not_locked");
        const entry = fs.lstatSync(file);
        const temp = stamp + "." + process.pid;
        fs.writeFileSync(temp, `${entry.dev}:${entry.ino}`, { mode: 0o600, flag: "wx" });
        fs.renameSync(temp, stamp);
      },
      // C5 rechecks ownership, mode, directory and inode before unlinking.
      async stale(target, entry) {
        if (!held || target !== file || !fs.existsSync(stamp) || !fs.lstatSync(stamp).isFile()) return false;
        return fs.readFileSync(stamp, "utf8") === `${entry.dev}:${entry.ino}` && (await refused(file));
      },
      close() {
        if (held) {
          held = false;
          fs.closeSync(fd);
        }
      },
    };
  } finally {
    if (!held) fs.closeSync(fd);
  }
}

// Never use the contender's parent PID as evidence about the lock holder.
// Only compare a top-level pid from the requested, app-owned service.
export function managedHolder(pid: number, uid: number, inspect = printService) {
  if (pid === process.pid) return false;
  return ["dev.talktalk.shell.core", "dev.talktalk.shell.dev.core"].some((label) => {
    const target = "gui/" + uid + "/" + label;
    const [header, ...lines] = inspect(target).split("\n");
    if (header?.trim() !== target + " = {") return false;
    let depth = 1;
    for (const raw of lines) {
      const line = raw.trim();
      if (line === "}") {
        if (--depth === 0) break;
      } else if (line.endsWith(" {")) depth++;
      else if (depth === 1 && line === "pid = " + pid) return true;
    }
    return false;
  });
}

function printService(target: string) {
  const result = spawnSync("/bin/launchctl", ["print", target], {
    encoding: "utf8",
    timeout: 1000,
    env: {},
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout : "";
}
