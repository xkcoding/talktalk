import { lstatSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { readRegular } from "../dispatch/regular-file.ts";
import type { FileDelta } from "./tamper/types.ts";

// Compare literal paths only. No runner, shell, module loader or package
// script is executed to discover an input.
function add(paths: Set<string>, dir: string, name: unknown) {
  if (typeof name !== "string" || !name || name.startsWith("/") || name.includes("\0")) return;
  const path = normalize(join(dir, name)).toLowerCase();
  if (path.startsWith("../") || path === "..") return;
  paths.add(path);
}
export function scriptInputs(paths: Set<string>, dir: string, command: string) {
  for (const match of command.matchAll(/"([^"]+)"|'([^']+)'|[^\s;&|"'()]+/g)) {
    const token = match[1] ?? match[2] ?? match[0];
    if (token.includes("/") || /\.(?:[cm]?[jt]sx?|sh|py|rb)$/i.test(token)) add(paths, dir, token);
  }
}
function collect(paths: Set<string>, path: string, content: string) {
  const dir = dirname(path);
  try {
    if (path.toLowerCase().endsWith("bunfig.toml")) {
      const config = Bun.TOML.parse(content);
      for (const section of [config, Reflect.get(config, "test")]) {
        if (!section || typeof section !== "object") continue;
        const items: unknown = Reflect.get(section, "preload");
        for (const name of Array.isArray(items) ? items : [items]) {
          add(paths, dir, name);
          if (typeof name === "string" && !/\.[^/]+$/.test(name))
            for (const ext of ["ts", "tsx", "js", "jsx", "mjs", "cjs"]) {
              add(paths, dir, name + "." + ext);
              add(paths, dir, name + "/index." + ext);
            }
        }
      }
    } else {
      const pkg: unknown = JSON.parse(content);
      if (!pkg || typeof pkg !== "object" || !("scripts" in pkg) || !pkg.scripts || typeof pkg.scripts !== "object")
        return;
      for (const command of Object.values(pkg.scripts))
        if (typeof command === "string") scriptInputs(paths, dir, command);
    }
  } catch {
    // A malformed changed manifest is itself flagged. Never evaluate it.
  }
}
const manifest = new Bun.Glob("**/{bunfig.toml,package.json}");
export async function runnerInputs(root: string, files: FileDelta[], candidate: (path: string) => Promise<Buffer>) {
  const paths = new Set<string>();
  // Unchanged manifests also control candidate checks. The detached base has
  // no live agent writes. Never follow links to discover runner settings.
  for await (const name of manifest.scan({ cwd: root, dot: true, followSymlinks: false, onlyFiles: true })) {
    const file = join(root, name);
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size <= 1024 * 1024) collect(paths, name, readRegular(file, stat).toString());
  }
  for (const file of files) {
    if (!file.deleted && manifest.match(file.path.toLowerCase()))
      collect(paths, file.path, (await candidate(file.path)).toString());
  }
  return paths;
}
