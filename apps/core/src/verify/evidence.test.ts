import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";

import { tid } from "../authz/testing/builders.ts";
import { fixture } from "../dispatch/fixture.ts";
import { sampleCandidate as candidate } from "../dispatch/verification-fixture.ts";
import { Redactor } from "../secrets/redaction.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { attempts } from "./classify.ts";
import { evidenceFiles, registerEvidence, sha256 } from "./evidence.ts";

test("INV-VERIFY-002 immutable digest, addenda, binding and redacted tails", async () => {
  const { store, path, command } = await fixture({}, registerEvidence);
  try {
    const redactor = new Redactor();
    const injected = "synthetic-fixture-text";
    redactor.register(SecretValue.fromText(injected));
    const files = evidenceFiles(dirname(path), redactor);
    const output = "Authorization: Bearer " + "fixture".repeat(5) + "\n" + injected;
    const verdict = await attempts(() =>
      Promise.resolve([
        { phase: "check", command: "tsc", exit: 0, durationMs: 5, denials: 2, timedOut: false, output },
      ]),
    );
    const data = {
      taskId: tid("task", 1),
      candidate,
      evidenceRef: tid("evidence", 1),
      verdict,
      defaultChecks: "confirmed" as const,
      defaults: ["tsc"],
      ignoredFilesReused: false,
      baseTasks: "a",
      configuration: {},
      tools: { tsc: "7" },
      flags: [],
      checklist: { unchecked: [] },
    };
    const { ref, record } = files.write(data);
    expect((await store.commit(command("seal"), () => ({ result: {}, records: [record] }))).ok).toBe(true);
    expect(store.snapshot(["verification"]).records[0]?.fields["digest"]).toBe(ref.digest);
    expect(() => files.write({ ...data, baseTasks: "rewrite" })).toThrow();
    for (const key of Object.keys(candidate)) expect(() => files.read(ref, { ...candidate, [key]: "other" })).toThrow();
    const addendum = files.append(ref, "pr", { number: 1 });
    expect(addendum.startsWith(tmpdir())).toBe(true);
    expect(readFileSync(addendum, "utf8")).toContain(ref.digest);
    expect(() => files.append(ref, "pr", {})).toThrow();
    const bytes = files.read(ref, candidate);
    expect(sha256(bytes)).toBe(ref.digest);
    expect(bytes).not.toContain(injected);
    expect(bytes).not.toContain("fixture".repeat(5));
    expect(bytes).toContain(sha256(redactor.text(output)));
    expect(bytes).toContain('"denials":2');
    const missing = await attempts(async () => [
      { phase: "check", command: "tsc", exit: 0, durationMs: 5, denials: null, timedOut: false, output },
    ]);
    const unavailable = files.write({ ...data, evidenceRef: tid("evidence", 2), verdict: missing });
    expect(JSON.parse(files.read(unavailable.ref, candidate))).toMatchObject({
      denials: null,
      status: "pass",
      history: [[{ denials: null }]],
    });
  } finally {
    store.close();
  }
});
