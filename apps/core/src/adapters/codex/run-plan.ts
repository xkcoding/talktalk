import fs from "node:fs";
import { isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";

import { controllingTty } from "../../lanes/profile/tty.ts";
import { contractLayout, prepareContractLayout, type ContractLayout } from "./real-host-layout.ts";
import { digest } from "./schema.ts";

/** Read-only import inventory. Bun resolves installed dependencies; no fetching or importing the host. */
export function importInventory(root: string, entries: readonly string[]): Record<string, string> {
  const files = new Map<string, string>();
  const visit = (file: string) => {
    const actual = fs.realpathSync(file);
    if (!actual.startsWith(`${root}/`)) throw new Error("contract_import_outside_worktree");
    const name = path.relative(root, actual);
    if (files.has(name)) return;
    const bytes = fs.readFileSync(actual);
    files.set(name, digest(bytes));
    if (!/\.[cm]?[jt]sx?$/.test(actual)) return;
    const loader = /\.tsx?$/.test(actual) ? "ts" : "js";
    const imports = new Bun.Transpiler({ loader }).scanImports(bytes);
    for (const entry of imports) {
      if (entry.path.startsWith("node:") || entry.path.startsWith("bun:") || isBuiltin(entry.path)) continue;
      visit(Bun.resolveSync(entry.path, path.dirname(actual)));
    }
  };
  for (const entry of entries) visit(path.join(root, entry));
  return Object.fromEntries([...files].toSorted(([a], [b]) => a.localeCompare(b)));
}
const adapter = "apps/core/src/adapters/codex";
function currentRunAttestation() {
  const root = fs.realpathSync(path.resolve(import.meta.dir, "../../../../.."));
  const manifest: { version: string; binarySha256: string; source: { realpath: string } } = JSON.parse(
    fs.readFileSync(path.join(import.meta.dir, "generator-manifest.json"), "utf8"),
  );
  const binary = fs.realpathSync("/opt/homebrew/bin/codex");
  if (binary !== manifest.source.realpath || digest(fs.readFileSync(binary)) !== manifest.binarySha256)
    throw new Error("contract_executable_changed");
  const layout = contractLayout(root, os.homedir(), binary, controllingTty(process.pid));
  const imports = importInventory(root, [
    `${adapter}/real-host.ts`,
    `${adapter}/contract-runner.ts`,
    `${adapter}/run-plan.ts`,
    `${adapter}/generator-manifest.json`,
    `${adapter}/CODEX_VERSION`,
    "bun.lock",
  ]);
  return {
    layout,
    attestation: {
      root,
      host: `${adapter}/real-host.ts`,
      hostSha256: imports[`${adapter}/real-host.ts`],
      executable: "/opt/homebrew/bin/codex",
      realpath: binary,
      binarySha256: manifest.binarySha256,
      version: manifest.version,
      profileSha256: layout.profileSha256,
      ownTty: layout.profile.ownTty,
      imports: { files: Object.keys(imports), sha256: Object.values(imports) },
      plan: {
        ...layout.plan,
        network: {
          ...layout.plan.network,
          allow: layout.plan.network.allow.map((host) => ({ host, port: 443 })),
        },
      },
    },
  };
}
export function verifyRunPlan(): ContractLayout {
  const { layout, attestation } = currentRunAttestation();
  const saved = fs.readFileSync(path.join(import.meta.dir, "RUN-ATTESTATION.json"), "utf8");
  if (
    saved !== `${JSON.stringify(attestation, null, 2)}\n` ||
    fs.readFileSync(path.join(import.meta.dir, "REAL-PROFILE.sb"), "utf8") !== layout.profileText
  )
    throw new Error("contract_run_plan_changed");
  return layout;
}
if (import.meta.main) {
  if (process.argv.length !== 3 || !["--write", "--check"].includes(process.argv[2] ?? ""))
    throw new Error("run_plan_usage");
  if (process.argv[2] === "--write") {
    const { layout, attestation } = currentRunAttestation();
    prepareContractLayout(layout);
    fs.writeFileSync(path.join(import.meta.dir, "RUN-ATTESTATION.json"), `${JSON.stringify(attestation, null, 2)}\n`);
    fs.writeFileSync(path.join(import.meta.dir, "REAL-PROFILE.sb"), layout.profileText);
    console.log(`Prepared review artifacts; ${attestation.imports.files.length} files; no native execution`);
  } else {
    verifyRunPlan();
    console.log("PASS: executable, profile and full import closure match the run plan; no native execution");
  }
}
