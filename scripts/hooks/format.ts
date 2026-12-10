// Post-edit hook: formats the edited files with oxfmt. Never blocks.
//   bun scripts/hooks/format.ts --agent=claude|codex|agy|omp [files…]
import path from "node:path";

import { agentFromArgs, emit, get, readPayload, text } from "./io.ts";
import { patchFiles } from "./policy.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const agent = agentFromArgs(process.argv);
const payload = await readPayload();
const cwd = text(get(payload, "cwd")) || ROOT;

const candidates: unknown[] = {
  claude: [get(payload, "tool_input", "file_path")],
  codex: [...patchFiles(text(get(payload, "tool_input", "command")), cwd)],
  agy: [get(payload, "toolCall", "args", "Path")],
  omp: process.argv.slice(2).filter((arg) => !arg.startsWith("--")),
}[agent];

const files = candidates
  .filter((file): file is string => typeof file === "string" && file.length > 0)
  .map((file) => path.resolve(cwd, file))
  .filter((file) => file.startsWith(`${ROOT}${path.sep}`));

if (files.length > 0) {
  const result = Bun.spawnSync(
    [path.join(ROOT, "node_modules/.bin/oxfmt"), "--no-error-on-unmatched-pattern", ...files],
    {
      cwd: ROOT,
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (result.exitCode !== 0) console.error(`oxfmt could not format ${files.join(", ")}:\n${result.stderr.toString()}`);
}
if (agent === "agy") emit({});
