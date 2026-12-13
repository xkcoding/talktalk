import { isPlainObject } from "@talktalk/protocol";

import {
  refuse,
  type EffectContext,
  type OpResult,
  type SessionIdentity,
  type SourceRef,
  type WriteAccepted,
} from "../contract.ts";
import { contentEvents, wireId, type Redact } from "./content-events.ts";
import type { IsolationGate } from "./isolation-gate.ts";
import { validJournalSource, type LifecycleRpc } from "./journal-rpc.ts";
import type { CodexPolicy } from "./policy.ts";

/** The pinned resume processor can replay one previous turn's counters after the response.
 * Consume only validated metadata. Never turn restored counters into fresh usage. */
export class ResumeUsage {
  #pending: { threadId: string; offset: number } | undefined;
  arm(threadId: string, offset: number): void {
    this.#pending = { threadId, offset };
  }
  clear(): void {
    this.#pending = undefined;
  }
  consume(method: string, params: Record<string, unknown>, offset: number, redact: Redact): boolean {
    const pending = this.#pending;
    if (
      !pending ||
      method !== "thread/tokenUsage/updated" ||
      offset <= pending.offset ||
      params["threadId"] !== pending.threadId ||
      !contentEvents(method, params, redact)
    )
      return false;
    this.clear();
    return true;
  }
}

interface ThreadPorts {
  readonly resumeUsage: ResumeUsage;
  readonly identity: SessionIdentity;
  readonly policy: CodexPolicy;
  readonly rpc: LifecycleRpc;
  readonly isolation: Pick<IsolationGate, "beforeThread" | "afterThread" | "ready">;
  readonly alive: () => boolean;
}
export async function openThread(
  ports: ThreadPorts,
  ctx: EffectContext,
  resumeId?: string,
): Promise<OpResult<{ threadId: string; source: SourceRef; written: WriteAccepted }>> {
  const before = await ports.isolation.beforeThread();
  if (!before.ok) return before;
  if (!ports.alive()) return refuse("not_ready", "lifecycle_closed");
  const call =
    resumeId === undefined
      ? ports.rpc.submit("thread/start", ports.policy.thread(), ctx)
      : ports.rpc.submit("thread/resume", ports.policy.resume(resumeId), ctx);
  const written = await call.written;
  if (!written.ok) return written;
  const reply = await call.response;
  if (!reply.ok) return reply;
  const { value, source } = reply.value;
  if (
    !validJournalSource(source, ports.identity) ||
    !isPlainObject(value) ||
    !isPlainObject(value["thread"]) ||
    !wireId(value["thread"]["id"]) ||
    !ports.policy.matchesResponse(value) ||
    value["thread"]["cwd"] !== ports.policy.cwd ||
    (resumeId !== undefined && value["thread"]["id"] !== resumeId)
  )
    return refuse("protocol_error", "thread_response_mismatch");
  const threadId = value["thread"]["id"];
  if (resumeId !== undefined) ports.resumeUsage.arm(threadId, source.journalOffset);
  const after = await ports.isolation.afterThread(threadId, value);
  if (!after.ok) return after;
  if (!ports.alive() || !ports.isolation.ready) return refuse("not_ready", "isolation_broken");
  return { ok: true, value: { threadId, source, written: written.value } };
}
