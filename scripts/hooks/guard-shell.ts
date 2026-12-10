// Pre-shell hook: blocks commands that bypass the git hooks (git commit --no-verify / -n, …).
//   bun scripts/hooks/guard-shell.ts --agent=claude|codex|agy
import { agentFromArgs, emit, get, readPayload, text } from "./io.ts";
import { blockedShellReason } from "./policy.ts";

const agent = agentFromArgs(process.argv);
const payload = await readPayload();
const command = text(
  agent === "agy" ? get(payload, "toolCall", "args", "CommandLine") : get(payload, "tool_input", "command"),
);
const reason = blockedShellReason(command);

if (agent === "agy") {
  emit(reason === undefined ? { decision: "allow" } : { decision: "deny", reason });
} else if (reason !== undefined) {
  emit({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  });
}
