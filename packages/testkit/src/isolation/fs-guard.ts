// Write guard: no test may create, change or delete anything under a protected root.
import fs from "node:fs";

import { isProtectedPath, toPath } from "./paths.ts";
import { field, isObject, patchFunction, replaceBuiltin } from "./replace-module.ts";
import type { ViolationLog } from "./violations.ts";

// Function name -> indexes of path arguments that are written to.
const WRITERS: Record<string, readonly number[]> = {
  appendFile: [0],
  chmod: [0],
  chown: [0],
  copyFile: [1],
  cp: [1],
  createWriteStream: [0],
  lchown: [0],
  link: [1],
  lutimes: [0],
  mkdir: [0],
  mkdtemp: [0],
  rename: [0, 1],
  rm: [0],
  rmdir: [0],
  symlink: [1],
  truncate: [0],
  unlink: [0],
  utimes: [0],
  writeFile: [0],
};

const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants;
const WRITE_FLAGS = O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND;

function opensForWrite(flags: unknown): boolean {
  if (typeof flags === "string") return /[wa+]/.test(flags);
  if (typeof flags === "number") return (flags & WRITE_FLAGS) !== 0;
  return false;
}

const FIX =
  "Tests must never write to other agents' homes or ~/Library/Application Support; use the temp HOME (os.homedir()) instead";

export function installFsGuard(roots: readonly string[], log: ViolationLog): void {
  const check = (api: string, value: unknown): void => {
    const target = toPath(value);
    if (target !== undefined && isProtectedPath(target, roots)) {
      throw log.record("agent-home-write", `${api}(${target})`, FIX);
    }
  };

  const guard = (target: object, label: string, name: string, indexes: readonly number[]) =>
    patchFunction(
      target,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          for (const index of indexes) check(`${label}.${name}`, args[index]);
          return original.apply(this, args);
        },
    );

  const guardOpen = (target: object, label: string, name: string) =>
    patchFunction(
      target,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          if (opensForWrite(args[1])) check(`${label}.${name}`, args[0]);
          return original.apply(this, args);
        },
    );

  for (const [name, indexes] of Object.entries(WRITERS)) {
    guard(fs, "fs", name, indexes);
    guard(fs, "fs", `${name}Sync`, indexes);
    guard(fs.promises, "fs.promises", name, indexes);
  }
  guardOpen(fs, "fs", "open");
  guardOpen(fs, "fs", "openSync");
  guardOpen(fs.promises, "fs.promises", "open");

  patchFunction(
    Bun,
    "write",
    (original) =>
      function (this: unknown, ...args: unknown[]) {
        const destination = args[0];
        check("Bun.write", isObject(destination) ? field(destination, "name") : destination);
        return original.apply(this, args);
      },
  );

  patchFunction(
    Bun,
    "file",
    (original) =>
      function (this: unknown, ...args: unknown[]) {
        const file = original.apply(this, args);
        const target = toPath(args[0]);
        if (!isObject(file) || target === undefined || !isProtectedPath(target, roots)) return file;
        return new Proxy(file, {
          get(object, property, receiver): unknown {
            if (property === "write" || property === "writer" || property === "delete" || property === "unlink") {
              return () => check(`Bun.file().${property}`, target);
            }
            return Reflect.get(object, property, receiver);
          },
        });
      },
  );

  replaceBuiltin(["node:fs", "fs"], fs);
  replaceBuiltin(["node:fs/promises", "fs/promises"], fs.promises);
}
