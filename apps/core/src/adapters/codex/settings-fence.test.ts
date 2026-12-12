import { expect, test } from "bun:test";

import { testIdentity } from "../../../../../packages/testkit/src/agents/ports.ts";
import { CodexPolicy } from "./policy.ts";
import { SettingsFence } from "./settings-fence.ts";

function fence() {
  const identity = testIdentity();
  const policy = CodexPolicy.from(
    identity,
    { validated: true, laneId: identity.laneId, connEpoch: identity.connEpoch, agentRealPath: "/codex" },
    { cwd: "/lane", approvalPolicy: "on-request" },
  );
  if (!policy.ok) throw new Error("fixture_policy");
  return new SettingsFence(policy.value);
}

test("pre-turn sandbox expectation follows the actual thread response", () => {
  const h = fence();
  const settings = {
    cwd: "/lane",
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    environments: null,
    sandboxPolicy: { type: "readOnly", networkAccess: true },
  };
  h.bind("thread", { ...settings, sandbox: settings.sandboxPolicy });
  expect(h.matches({ threadId: "thread", threadSettings: settings })).toBe(true);
});
