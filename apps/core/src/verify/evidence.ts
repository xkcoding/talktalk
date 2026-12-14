import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fields, isIdOf, type TaskId, type EvidenceId } from "@talktalk/protocol";

import { sameCandidate, type Candidate } from "../dispatch/domain/done-guard.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Registry } from "../store/registry.ts";
import { recordTableSql } from "../store/schema.ts";
import type { RecordOp } from "../store/types.ts";
import type { Verdict } from "./classify.ts";

export function registerEvidence(registry: Registry) {
  registry.registerMigrations("evidence", [{ version: 1, sql: recordTableSql("evidence_bundles") }]);
  registry.registerRecordKind({ kind: "evidence.bundle", table: "evidence_bundles", topic: "verification" });
}
export function sha256(value: string) {
  return "sha256:" + new Bun.CryptoHasher("sha256").update(value).digest("hex");
}
type Binding = { taskId: TaskId; candidate: Candidate; evidenceRef: EvidenceId };
type Bundle = Binding & {
  verdict: Verdict;
  defaultChecks: "confirmed" | "unconfirmed";
  defaults: string[];
  ignoredFilesReused: boolean;
  baseTasks: string | null;
  configuration: unknown;
  tools: Record<string, string>;
  flags: readonly { id: string }[];
  checklist: { unchecked: string[] };
  diff?: string;
  logs?: string;
};
type Reference = Binding & { digest: string };

function safe(redactor: Redactor, value: unknown) {
  const result = redactor.data(value);
  if (!result.ok) throw Error("Evidence redaction refused");
  return JSON.stringify(result.value);
}
function directory(root: string, { taskId, candidate, evidenceRef }: Binding) {
  if (!isIdOf("task", taskId) || !isIdOf("evidence", evidenceRef) || !fields.candidate.decode(candidate).ok)
    throw Error("Invalid binding");
  return join(root, "evidence", taskId, candidate.candidateSha);
}
export function evidenceFiles(root: string, redactor: Redactor) {
  function read(ref: Reference, current: Candidate) {
    if (!sameCandidate(ref.candidate, current) || !fields.digest.decode(ref.digest).ok) throw Error("Stale evidence");
    const bytes = readFileSync(join(directory(root, ref), ref.evidenceRef + ".json"), "utf8");
    if (sha256(bytes) !== ref.digest) throw Error("Evidence digest mismatch");
    const value: unknown = JSON.parse(bytes);
    if (
      !value ||
      typeof value !== "object" ||
      !("candidate" in value) ||
      !("taskId" in value) ||
      value.taskId !== ref.taskId ||
      !("evidenceRef" in value) ||
      value.evidenceRef !== ref.evidenceRef
    )
      throw Error("Evidence identity mismatch");
    const binding = fields.candidate.decode(value.candidate);
    if (!binding.ok || !sameCandidate(binding.value, current)) throw Error("Stale evidence");
    return bytes;
  }
  return {
    read,
    write(bundle: Bundle) {
      const { verdict, baseTasks, configuration, ...metadata } = bundle;
      let denials = 0;
      const history = verdict.history.map((run) =>
        run.map(({ output, ...result }) => {
          denials += result.denials;
          const clean = redactor.text(output);
          return {
            ...result,
            tail: clean.slice(-4096),
            outputDigest: sha256(clean),
            isDefault: bundle.defaults.includes(result.command),
          };
        }),
      );
      const bytes = safe(redactor, {
        ...metadata,
        history,
        denials,
        status: verdict.incomplete ? "incomplete" : verdict.outcome,
        baseTasksDigest: baseTasks === null ? null : sha256(baseTasks),
        configDigest: sha256(JSON.stringify(configuration)),
        noDefaults: !bundle.defaults.length,
      });
      const { candidate, evidenceRef, taskId } = bundle;
      const dir = directory(root, bundle);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, evidenceRef + ".json"), bytes, { flag: "wx", mode: 0o400, flush: true });
      const ref = { candidate, evidenceRef, taskId, digest: sha256(bytes) };
      read(ref, candidate);
      const record: RecordOp = {
        op: "insert",
        kind: "evidence.bundle",
        id: evidenceRef,
        fields: {
          ...ref,
          flags: bundle.flags.map((f) => f.id),
          unchecked: bundle.checklist.unchecked,
          incomplete: verdict.incomplete,
        },
        decider: "rule:verify.seal",
      };
      return { ref, record };
    },
    append(ref: Reference, name: string, fact: unknown) {
      read(ref, ref.candidate);
      if (!/^[a-z0-9_-]+$/.test(name)) throw Error("Invalid addendum");
      const bytes = safe(redactor, { digest: ref.digest, fact });
      const path = join(directory(root, ref), ref.evidenceRef + "-" + name + ".json");
      writeFileSync(path, bytes, { flag: "wx", mode: 0o400, flush: true });
      return path;
    },
  };
}
