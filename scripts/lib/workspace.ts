// Workspace map: which package owns a file, and which packages depend on which.
import { existsSync } from "node:fs";
import path from "node:path";

import { ROOT } from "./proc.ts";

export interface Pkg {
  /** Directory relative to the repo root; "." for the root (scripts/ and root config). */
  readonly dir: string;
  readonly name: string;
  readonly tsconfigs: readonly string[];
  readonly workspaceDeps: readonly string[];
}

const PACKAGE_DIRS = ["apps/core", "apps/shell", "packages/protocol", "packages/testkit"] as const;

interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export async function loadWorkspace(): Promise<Pkg[]> {
  const packages: Pkg[] = [{ dir: ".", name: "talktalk", tsconfigs: ["tsconfig.json"], workspaceDeps: [] }];
  for (const dir of PACKAGE_DIRS) {
    const manifest: Manifest = await Bun.file(path.join(ROOT, dir, "package.json")).json();
    const deps = { ...manifest.dependencies, ...manifest.devDependencies };
    packages.push({
      dir,
      name: manifest.name ?? dir,
      tsconfigs: ["tsconfig.json", "tsconfig.node.json"]
        .filter((file) => existsSync(path.join(ROOT, dir, file)))
        .map((file) => path.join(dir, file)),
      workspaceDeps: Object.entries(deps)
        .filter(([, version]) => version.startsWith("workspace:"))
        .map(([name]) => name),
    });
  }
  return packages;
}

/** Changes to these affect every package. */
const GLOBAL_FILES = new Set([
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.base.json",
  ".oxlintrc.json",
  "knip.jsonc",
  ".dependency-cruiser.cjs",
]);

export function ownerOf(file: string, packages: readonly Pkg[]): Pkg | undefined {
  const owner = packages.find((pkg) => pkg.dir !== "." && file.startsWith(`${pkg.dir}/`));
  if (owner !== undefined) return owner;
  if (file.startsWith("scripts/") || !file.includes("/")) return packages.find((pkg) => pkg.dir === ".");
  return undefined;
}

/** Packages owning a changed file, plus every package that (transitively) depends on them. */
export function affectedPackages(files: readonly string[], packages: readonly Pkg[]): Pkg[] {
  if (files.some((file) => GLOBAL_FILES.has(file) || file.startsWith("packages/testkit/src/"))) return [...packages];
  const affected = new Set(files.map((file) => ownerOf(file, packages)).filter((pkg) => pkg !== undefined));
  let grew = true;
  while (grew) {
    grew = false;
    for (const pkg of packages) {
      if (!affected.has(pkg) && pkg.workspaceDeps.some((dep) => [...affected].some((a) => a.name === dep))) {
        affected.add(pkg);
        grew = true;
      }
    }
  }
  return packages.filter((pkg) => affected.has(pkg));
}
