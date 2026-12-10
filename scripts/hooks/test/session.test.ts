import { expect, test } from "bun:test";

import { sessionChanges, sessionKey } from "../session.ts";

test.each([
  ["nothing changed during the session", { "a.ts": "1" }, { "a.ts": "1" }, []],
  [
    "other work dirty before the session is ignored",
    { "other.ts": "9" },
    { "other.ts": "9", "mine.ts": "2" },
    ["mine.ts"],
  ],
  ["a file dirty before and edited during the session counts", { "a.ts": "1" }, { "a.ts": "2" }, ["a.ts"]],
  ["a file reverted to clean is not gated", { "a.ts": "1" }, {}, []],
] as const)("%s", (_name, baseline, current, expected) => {
  expect(sessionChanges(baseline, current)).toEqual([...expected]);
});

test.each([
  ["claude", { session_id: "abc-123" }, "claude-abc-123"],
  ["agy", { conversationId: "c/1" }, "agy-c_1"],
  ["omp", {}, "omp"],
] as const)("session key for %s", (agent, payload, key) => {
  expect(sessionKey(agent, payload)).toBe(key);
});
