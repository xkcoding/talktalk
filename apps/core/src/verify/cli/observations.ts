import { fields } from "@talktalk/protocol";

import type { Candidate } from "../../dispatch/domain/done-guard.ts";
import { isRecord } from "../../store/record.ts";
import { sha256 } from "../evidence.ts";

const pass = { pass: true } as const;
const fail = (reason: string) => ({ pass: false, reason }) as const;
type Identity = { candidate: Candidate; taskId: string; evidenceRef: string };
type Binding = {
  pinned: Candidate;
  task: Identity & { bundleDigest: string };
  request: Candidate;
  result: Identity & { outcome: string };
  record: Identity & { digest: string };
  file: string;
  baseTasksDigest: string;
  candidateRef: string;
  targetRef: string;
};

const checks = ["grep -Fxq TT_U1_OK marker.txt", "openspec validate u1-live-marker --strict"];
function bothChecks(history: unknown) {
  if (!Array.isArray(history) || history.length !== 1) return false;
  const run: unknown = history[0];
  return (
    Array.isArray(run) &&
    run.length === 2 &&
    checks.every((command) =>
      run.some(
        (c: unknown) =>
          isRecord(c) &&
          c["command"] === command &&
          c["phase"] === "check" &&
          c["exit"] === 0 &&
          c["timedOut"] === false &&
          c["denials"] === 0 &&
          !c["infrastructure"],
      ),
    )
  );
}

// Only constant source and field names can enter a failure verdict.
export function checkBinding(b: Binding) {
  let file: unknown;
  try {
    file = JSON.parse(b.file);
  } catch {
    return fail("file.json");
  }
  if (!isRecord(file)) return fail("file.format");
  const { pinned, task, request, result, record } = b;
  for (const key of ["candidateSha", "headSha", "dirtyDigest", "targetSha"] as const) {
    if (!(key === "dirtyDigest" ? fields.digest : fields.sha).decode(pinned?.[key]).ok) return fail("pinned." + key);
    for (const [source, value] of [
      ["task", task?.candidate],
      ["request", request],
      ["result", result?.candidate],
      ["record", record?.candidate],
      ["file", file["candidate"]],
    ] as const) {
      if (!isRecord(value) || value[key] !== pinned[key]) return fail(source + "." + key);
    }
  }
  for (const key of ["taskId", "evidenceRef"] as const) {
    if (!task[key]) return fail("task." + key);
    if (task[key] !== result[key]) return fail("result." + key);
    if (task[key] !== record[key]) return fail("record." + key);
    if (task[key] !== file[key]) return fail("file." + key);
  }
  if (b.candidateRef !== pinned.candidateSha) return fail("candidateRef.candidateSha");
  if (b.targetRef !== pinned.targetSha) return fail("targetRef.targetSha");
  if (sha256(b.file) !== record.digest) return fail("file.digest");
  if (task.bundleDigest !== record.digest) return fail("task.bundleDigest");
  if (!fields.digest.decode(b.baseTasksDigest).ok || file["baseTasksDigest"] !== b.baseTasksDigest)
    return fail("file.baseTasksDigest");
  if (result.outcome !== "pass") return fail("result.outcome");
  if (file["status"] !== "pass" || file["denials"] !== 0 || !bothChecks(file["history"])) return fail("file.checks");
  return pass;
}

function consecutive(offset: number, head: number, items: number[]) {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    Number.isSafeInteger(head) &&
    head > offset &&
    items.length === head - offset &&
    items.every((item, i) => item === offset + i + 1)
  );
}

type Delivery = { offset: number; outboxId: string; claimEpoch: number; type: string };
type Cancellation = {
  barrier: number;
  head: number;
  journal: Delivery[];
  receipts: (Delivery & { done: unknown })[];
  hostExited: unknown;
  agentExited: unknown;
  sendable: number;
  markerAbsent: unknown;
};
export function checkCancellation(c: Cancellation) {
  if (
    !consecutive(
      c.barrier,
      c.head,
      c.journal.map((d) => d.offset),
    )
  )
    return fail("journal.offset");
  const expected = ["agent.interrupt", "dispatch.stop"];
  if (c.journal.length !== 2 || c.receipts.length !== 2 || new Set(c.journal.map((d) => d.outboxId)).size !== 2)
    return fail("journal.count");
  for (const [i, d] of c.journal.entries()) {
    if (d.type !== expected[i] || !d.outboxId || !Number.isSafeInteger(d.claimEpoch) || d.claimEpoch < 1)
      return fail("journal.delivery");
    if (
      !c.receipts.some(
        (r) =>
          r.done === true &&
          r.offset === d.offset &&
          r.type === d.type &&
          r.outboxId === d.outboxId &&
          r.claimEpoch === d.claimEpoch,
      )
    )
      return fail("journal.receipt");
  }
  if (c.hostExited !== true || c.agentExited !== true || c.sendable !== 0 || c.markerAbsent !== true)
    return fail("shutdown");
  return pass;
}

type ProcessIdentity = { pid: number; start: string };
type Members = { host: ProcessIdentity; agent: ProcessIdentity };
type Sample = Members & { corePid: number; bootId: string; pending: string; turn: string; completed: unknown };
type Replay = {
  before: Sample;
  during: Members;
  after: Sample;
  authenticated: unknown;
  starts: number;
  offset: number;
  head: number;
  applied: number[];
};
const pid = (n: number) => Number.isSafeInteger(n) && n > 1;
export function checkRestart(r: Replay) {
  const { before, during, after } = r;
  if (
    !pid(before.corePid) ||
    !pid(after.corePid) ||
    before.corePid === after.corePid ||
    !before.bootId ||
    !after.bootId ||
    before.bootId === after.bootId
  )
    return fail("core.identity");
  for (const key of ["host", "agent"] as const) {
    const original = before[key];
    if (
      !pid(original.pid) ||
      !original.start ||
      [during, after].some((s) => s[key]?.pid !== original.pid || s[key].start !== original.start)
    )
      return fail(key + ".identity");
  }
  if (new Set([before.corePid, after.corePid, before.agent.pid, before.host.pid]).size !== 4)
    return fail("identity.collision");
  if (
    r.starts !== 1 ||
    r.authenticated !== true ||
    !before.pending ||
    before.pending !== after.pending ||
    !before.turn ||
    before.turn !== after.turn ||
    before.completed !== false ||
    after.completed !== false
  )
    return fail("turn.pending");
  if (!consecutive(r.offset, r.head, r.applied)) return fail("replay.offset");
  return pass;
}
