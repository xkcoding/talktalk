// Stop / turn-end hook: blocks the agent from finishing while the fast gate fails on the code or
// configuration files this session changed.
//   bun scripts/hooks/stop.ts --agent=claude|codex|agy|omp
//
// - Opt-out: TALKTALK_GATE_SKIP_STOP=1 (orchestrator sessions whose tree holds other agents'
//   in-progress work). CI still gates everything.
// - Session scope: only files whose content changed since the session baseline (written by
//   session-start.ts; created on the first stop when missing, which then does not block).
// - Fast subset: `scripts/gate --quick` (format, lint, CSS motion, typecheck, affected tests once).
//   --rerun-each 10, Rust and design gates run on pre-push and in CI.
import { writeFileSync } from "node:fs";
import path from "node:path";

import { agentFromArgs, emit, get, readPayload } from "./io.ts";
import { dirtyFingerprint, readBaseline, sessionChanges, sessionKey, stateDir, writeBaseline } from "./session.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const agent = agentFromArgs(process.argv);
const payload = await readPayload();

if (process.env["TALKTALK_GATE_SKIP_STOP"] === "1") process.exit(0);

// Loop guard: the agent is already continuing because of this hook — let it stop.
const continuing =
  get(payload, "stop_hook_active") === true ||
  get(payload, "continuationActive") === true ||
  get(payload, "continuation_active") === true;
if (continuing) process.exit(0);

const dir = stateDir(ROOT);
const key = sessionKey(agent, payload);
const baselineFile = path.join(dir, `${key}.baseline.json`);
const current = dirtyFingerprint(ROOT);
const baseline = readBaseline(baselineFile);
if (baseline === undefined) {
  writeBaseline(baselineFile, current);
  console.error("talktalk stop hook: no session baseline yet; recorded one. Changes from now on are gated.");
  process.exit(0);
}

const changed = sessionChanges(baseline, current).filter((file) => current[file] !== "deleted");
if (changed.length === 0) process.exit(0);

const listFile = path.join(dir, `${key}.files`);
writeFileSync(listFile, `${changed.join("\n")}\n`);
const gate = Bun.spawnSync([path.join(ROOT, "scripts/gate"), "--quick", `--files-from=${listFile}`], {
  cwd: ROOT,
  env: process.env,
  stdout: "pipe",
  stderr: "pipe",
});
if (gate.exitCode === 0) process.exit(0);

const output = `${gate.stdout.toString()}${gate.stderr.toString()}`;
const reason = [
  `The fast gate fails on ${changed.length} code/config file(s) this session changed.`,
  "Fix the failures below before finishing; do not report done (AGENTS.md R6). Full check: `bun run check:fast`.",
  "",
  output.length > 6000 ? `…${output.slice(-6000)}` : output,
].join("\n");

switch (agent) {
  case "claude":
  case "codex":
    emit({ decision: "block", reason });
    break;
  case "agy":
    emit({ decision: "continue", reason });
    break;
  case "omp":
    process.stdout.write(reason);
    process.exit(1);
}
