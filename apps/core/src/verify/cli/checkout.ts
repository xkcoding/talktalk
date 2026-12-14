// Preflight cannot even start git. Support this repo's regular SHA-1 checkouts
// and linked worktrees. An unsupported index or unavailable HEAD fails closed.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";

import { checkedIndex } from "../../dispatch/git-identity.ts";
import { readRegular } from "../../dispatch/regular-file.ts";
import { packedCommit } from "./packed-commit.ts";

export const supervisor = "apps/core/src/verify/cli/real-lane.ts";
function bytes(path: string) {
  if (realpathSync(path) !== path) throw Error("noncanonical");
  return readRegular(path, lstatSync(path));
}
const sha = (data: Buffer) => createHash("sha1").update(data).digest();
function object(kind: string, data: Buffer) {
  return sha(Buffer.concat([Buffer.from(kind + " " + data.length + "\0"), data]));
}

function metadata(root: string) {
  const dot = join(root, ".git");
  if (lstatSync(dot).isDirectory()) return { admin: dot, common: dot };
  const admin = /^gitdir: (\/[^\n]+)\n$/.exec(bytes(dot).toString())?.[1];
  if (!admin || !/\/\.git\/worktrees\/[^/]+$/.test(admin) || bytes(join(admin, "gitdir")).toString() !== dot + "\n")
    throw Error("worktree");
  return { admin, common: resolve(admin, "../..") };
}

function resolveRef(common: string, ref: string) {
  const path = join(common, ref);
  if (lstatSync(path, { throwIfNoEntry: false })) return bytes(path).toString().trim();
  for (const line of bytes(join(common, "packed-refs")).toString().split("\n")) {
    if (line.slice(40) === " " + ref) return line.slice(0, 40);
  }
  throw Error("Missing ref");
}

function headTree(admin: string, common: string) {
  const head = bytes(join(admin, "HEAD")).toString().trim();
  const ref = /^ref: (refs\/heads\/[a-zA-Z0-9._/-]+)$/.exec(head)?.[1];
  if (ref?.includes("..")) throw Error("ref");
  const id = ref ? resolveRef(common, ref) : head;
  if (!/^[a-f0-9]{40}$/.test(id)) throw Error("HEAD");
  const path = join(common, "objects", id.slice(0, 2), id.slice(2));
  const commit = lstatSync(path, { throwIfNoEntry: false })
    ? inflateSync(bytes(path))
    : packedCommit(common, id, bytes);
  if (sha(commit).toString("hex") !== id) throw Error("commit");
  return /^commit \d+\0tree ([a-f0-9]{40})\n/.exec(commit.toString())?.[1];
}

function readIndex(admin: string) {
  const data = bytes(checkedIndex(admin));
  if (data.readUInt32BE(4) > 3 || !sha(data.subarray(0, -20)).equals(data.subarray(-20))) throw Error("index");
  const entries = new Map<string, { mode: number; id: Buffer }>();
  let offset = 12;
  for (let i = 0; i < data.readUInt32BE(8); i++) {
    const flags = data.readUInt16BE(offset + 60);
    if (flags & 0xf000) throw Error("index flags");
    const end = data.indexOf(0, offset + 62);
    const name = data.toString("utf8", offset + 62, end);
    if (!name || entries.has(name)) throw Error("index path");
    entries.set(name, { mode: data.readUInt32BE(offset + 24), id: data.subarray(offset + 40, offset + 60) });
    offset += 8 * Math.ceil((end + 1 - offset) / 8);
  }
  return entries;
}

// Rebuild the tree in Git byte order. Both the index and the working
// bytes must agree with HEAD, even when staged content has the same size.
export function checkoutState(root: string) {
  const { admin, common } = metadata(root);
  const entries = readIndex(admin);
  if (!entries.has(supervisor)) return "untracked supervisor";
  function tree(dir: string): Buffer | undefined {
    const items: { key: Buffer; entry: Buffer }[] = [];
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = item.name;
      const file = join(dir, name);
      if (file === ".git") continue;
      const indexed = entries.get(file);
      let mode = "40000",
        id: Buffer;
      if (item.isDirectory()) {
        if (
          ["node_modules", "target", "dist", ".idea", ".vscode", ".openidea"].includes(name) ||
          file === "apps/shell/src-tauri/gen" ||
          file === ".claude/worktrees"
        )
          continue;
        const child = tree(file);
        if (!child) continue;
        id = child;
      } else {
        if (!indexed && (name === ".DS_Store" || (name.endsWith(".log") && !file.split("/").includes("fixtures"))))
          continue;
        if (!indexed || !item.isFile()) throw Error("dirty");
        const path = join(root, file);
        mode = lstatSync(path).mode & 0o100 ? "100755" : "100644";
        id = object("blob", bytes(path));
        if (!id.equals(indexed.id) || mode !== indexed.mode.toString(8)) throw Error("modified");
        entries.delete(file);
      }
      items.push({
        key: Buffer.from(name + (item.isDirectory() ? "/" : "")),
        entry: Buffer.concat([Buffer.from(mode + " " + name + "\0"), id]),
      });
    }
    if (items.length)
      return object("tree", Buffer.concat(items.toSorted((a, b) => Buffer.compare(a.key, b.key)).map((i) => i.entry)));
    return undefined;
  }
  const actual = tree("")?.toString("hex");
  return !actual || entries.size || actual !== headTree(admin, common) ? "dirty checkout" : undefined;
}
