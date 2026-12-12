import { expect, test } from "bun:test";

import { recordCapture, type RecordingInput, type RecordingPorts } from "./record.ts";

const input: RecordingInput = {
  scenario: "test-capture",
  version: "0.177.3",
  fingerprint: "a".repeat(64),
  epoch: 1,
  records: [
    { direction: "agent-to-client", frame: { id: "0", method: "item/commandExecution/requestApproval", params: {} } },
  ],
  expected: [{ type: "request.opened" }],
};
function fixture() {
  const files: { name: string; text: string }[] = [];
  const ports: RecordingPorts = {
    realAgents: true,
    ownerAuthorized: true,
    ci: false,
    scanner: {
      id: "injected-test-scanner",
      revision: 1,
      credentialSafe: true,
      scan: (text) => (text.includes("synthetic-secret") ? [{ rule: "test" }] : []),
    },
    writePair: (pair) => {
      files.push(...pair);
      return Promise.resolve();
    },
  };
  return { ports, files };
}
test.each(["opt-in", "owner", "ci", "missing-scanner", "unsafe-scanner", "wire-secret", "event-secret", "path", "pin"])(
  "record refuses %s before any file write",
  async (variant) => {
    const h = fixture();
    const ports = {
      ...h.ports,
      realAgents: variant !== "opt-in",
      ownerAuthorized: variant !== "owner",
      ci: variant === "ci",
      scanner:
        variant === "missing-scanner"
          ? undefined
          : variant === "unsafe-scanner"
            ? { ...h.ports.scanner!, credentialSafe: false }
            : h.ports.scanner,
    };
    const capture = {
      ...input,
      scenario: variant === "path" ? "../outside" : input.scenario,
      version: variant === "pin" ? "0.174.0" : input.version,
      records:
        variant === "wire-secret"
          ? [{ direction: "agent-to-client" as const, frame: { id: 0, result: "synthetic-secret" } }]
          : input.records,
      expected: variant === "event-secret" ? [{ secret: "synthetic-secret" }] : input.expected,
    };
    const error = await recordCapture(capture, ports).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect(h.files).toEqual([]);
    expect(String(error)).not.toContain("synthetic-secret");
  },
);
test("record scans both files and preserves typed IDs without normalization", async () => {
  const h = fixture();
  await recordCapture(input, h.ports);
  expect(h.files.map((file) => file.name)).toEqual([
    "codex-test-capture-0.177.3.ndjson",
    "codex-test-capture-0.177.3.expected.ndjson",
  ]);
  const row = JSON.parse(h.files[0]?.text.split("\n")[1] ?? "null");
  expect(row.frame.id).toBe("0");
});

test("scanner and sink exceptions never expose their arbitrary payload", async () => {
  const h = fixture();
  for (const ports of [
    {
      ...h.ports,
      scanner: {
        id: "test",
        revision: 1,
        credentialSafe: true,
        scan: () => {
          throw new Error("synthetic-secret");
        },
      },
    },
    { ...h.ports, writePair: () => Promise.reject(new Error("synthetic-secret")) },
  ]) {
    const failure = await recordCapture(input, ports).catch((error: unknown) => error);
    expect(String(failure)).toBe("Error: record_failed");
  }
});
