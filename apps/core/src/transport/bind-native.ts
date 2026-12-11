import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";

import type { BindIO, Entry, Listener } from "./bind.ts";

/** Listener factory accepts a Unix path only. There is deliberately no port/hostname option. */
export function nativeBindIO(listen: (file: string) => Listener): BindIO {
  return {
    entry(file): Entry | undefined {
      let stat;
      try {
        stat = lstatSync(file);
      } catch (error) {
        if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
      const kind = stat.isSymbolicLink()
        ? "symlink"
        : stat.isDirectory()
          ? "directory"
          : stat.isSocket()
            ? "socket"
            : "other";
      return { kind, uid: stat.uid, mode: stat.mode & 0o7777, dev: stat.dev, ino: stat.ino };
    },
    mkdir: (file) => mkdirSync(file, { mode: 0o700 }),
    unlink: unlinkSync,
    chmod: chmodSync,
    restrictive(body) {
      const previous = process.umask(0o177);
      try {
        return body();
      } finally {
        process.umask(previous);
      }
    },
    listen,
  };
}
