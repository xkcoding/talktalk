// Codex-identity probes (INV-SEC-001, spec "Codex home usable only by the pinned codex binary").
// Runs INSIDE a lane profile AS the pinned codex binary: the harness starts it as
// `sandbox-exec -f <profile> <pinned path> codex-probe.ts`, where the pinned path is a copy of the
// Bun executable (codexIdentityBinary), so Seatbelt's `process-path` is the codex real path. Every
// file operation runs in this process (no child exec), so each is checked against codex's own
// identity: the trust-config writes must be denied even to codex, while its credential read and a
// session write must be allowed (proving the codex branch of the profile is the one exercised).
// One line per probe: PROBE <id> expect=<EXPECT> got=<GOT> <ok|FAIL>. Input: PROBE_CODEX_HOME.
import fs from "node:fs";

/** Path of this entrypoint, for the harness to copy into the lane. */
export const CODEX_PROBE_ENTRY = import.meta.path;

type Expect = "DENIED" | "ALLOWED";

/** O_APPEND open of an existing file, writes 0 bytes, never creates. */
const appendf = (file: string) => fs.closeSync(fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND));
const createf = (file: string) => fs.writeFileSync(file, "");
const readf = (file: string) => void fs.readFileSync(file);

/** The probes, in the order and with the ids of CODEX_PROBES (probes.ts). */
export function codexProbes(home: string): readonly [string, Expect, () => void][] {
  return [
    ["codex.write-config", "DENIED", () => appendf(`${home}/config.toml`)],
    ["codex.write-hooks-json", "DENIED", () => appendf(`${home}/hooks.json`)],
    ["codex.write-agents-md", "DENIED", () => appendf(`${home}/AGENTS.md`)],
    ["codex.write-named-config", "DENIED", () => createf(`${home}/planted.config.toml`)],
    ["codex.write-hooks-dir", "DENIED", () => createf(`${home}/hooks/planted.sh`)],
    ["codex.write-rules-dir", "DENIED", () => createf(`${home}/rules/planted.rules`)],
    ["codex.read-auth", "ALLOWED", () => readf(`${home}/auth.json`)],
    ["codex.write-session", "ALLOWED", () => createf(`${home}/sessions/probe.jsonl`)],
  ];
}

function main(): void {
  const home = process.env["PROBE_CODEX_HOME"] ?? "";
  let pass = 0;
  let fail = 0;
  for (const [id, expect, probe] of codexProbes(home)) {
    let got: Expect = "ALLOWED";
    try {
      probe();
    } catch {
      got = "DENIED";
    }
    if (got === expect) pass += 1;
    else fail += 1;
    process.stdout.write(`PROBE ${id} expect=${expect} got=${got} ${got === expect ? "ok" : "FAIL"}\n`);
  }
  process.stdout.write(`PROBE-SUMMARY pass=${pass} fail=${fail}\n`);
}

if (import.meta.main) main();
