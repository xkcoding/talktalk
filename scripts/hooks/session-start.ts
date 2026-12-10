// Session-start hook: records the dirty code/config files as this session's baseline (only if the
// session has none yet, so resume/clear/compact keep the original). Prints nothing.
//   bun scripts/hooks/session-start.ts --agent=claude|codex|agy
import path from "node:path";

import { agentFromArgs, readPayload } from "./io.ts";
import { dirtyFingerprint, pruneState, readBaseline, sessionKey, stateDir, writeBaseline } from "./session.ts";

const ROOT = path.resolve(import.meta.dir, "../..");
const agent = agentFromArgs(process.argv);
const payload = await readPayload();
const dir = stateDir(ROOT);
pruneState(dir, Date.now());
const file = path.join(dir, `${sessionKey(agent, payload)}.baseline.json`);
if (readBaseline(file) === undefined) writeBaseline(file, dirtyFingerprint(ROOT));
