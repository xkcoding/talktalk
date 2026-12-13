import { realpath, readFile } from "node:fs/promises";
import { relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

import type { ContractHost } from "./contract-host.ts";
import { runContract } from "./contract-run.ts";
import { digest } from "./schema.ts";

/** Importing this module never starts a process. The supplied host owns all native effects. */
export async function contractMain(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const mode = args[0];
  if (args.length !== 1 || (mode !== "--check" && mode !== "--record")) throw new Error("contract_usage");
  if (env["TT_REAL_AGENTS"] !== "1" || env["CI"] || env["GITHUB_ACTIONS"]) throw new Error("contract_not_authorized");
  const approval = env["TT_CODEX_CONTRACT_APPROVAL"],
    hostPath = env["TT_CODEX_CONTRACT_HOST"],
    hostHash = env["TT_CODEX_CONTRACT_HOST_SHA256"];
  if (
    !approval ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(approval) ||
    !hostPath ||
    !hostHash ||
    !/^[a-f0-9]{64}$/.test(hostHash)
  )
    throw new Error("contract_host_and_approval_required");
  const root = await realpath(import.meta.dir),
    entry = await realpath(hostPath);
  const part = relative(root, entry);
  if (
    part === ".." ||
    part.startsWith("../") ||
    isAbsolute(part) ||
    !entry.endsWith(".ts") ||
    entry === (await realpath(import.meta.filename))
  )
    throw new Error("contract_host_path_refused");
  if (digest(await readFile(entry)) !== hostHash) throw new Error("contract_host_digest_mismatch");
  // The owner reviews this exact local module and its imports before authorizing the run.
  const loaded: { createContractHost?: (approvalId: string) => Promise<ContractHost> } = await import(
    pathToFileURL(entry).href
  );
  if (typeof loaded.createContractHost !== "function") throw new Error("contract_host_factory_missing");
  const host = await loaded.createContractHost(approval);
  const stop = () => {
    void host.close?.().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const manifest: { binarySha256: string; generatedSha256: string } = JSON.parse(
      await readFile(`${root}/generator-manifest.json`, "utf8"),
    );
    const facts = await runContract(host, {
      realAgents: true,
      ci: false,
      ownerApprovalId: approval,
      workspace: await realpath(`${root}/../../../../..`),
      binarySha256: manifest.binarySha256,
      schemaSha256: manifest.generatedSha256,
      record: mode === "--record",
    });
    // Facts contain fixed outcomes and only the plan's approved commands, never arbitrary tool output.
    const phases = facts.phases.map((phase) => ({
      ...phase,
      executions: phase.executions.map(({ command, ...proof }) => ({
        ...proof,
        commandSha256: digest(new TextEncoder().encode(command)),
      })),
    }));
    process.stdout.write(`${JSON.stringify({ status: "PASS", evidence: { ...facts, phases } })}\n`);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await host.close?.();
  }
}
if (import.meta.main) {
  try {
    await contractMain(process.argv.slice(2), process.env);
  } catch {
    process.stderr.write("FAIL: real Codex contract not accepted; check approved host, opt-in and evidence gates\n");
    process.exitCode = 1;
  }
}
