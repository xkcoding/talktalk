import { isPlainObject, type RpcId, type Scheduler } from "@talktalk/protocol";

import { refuse, type OpResult } from "../contract.ts";
import type { Envelope } from "./envelope.ts";
import type { McpServerElicitationRequestResponse } from "./generated/v2/McpServerElicitationRequestResponse.ts";
import { accountReady, checkIsolation } from "./isolation.ts";

interface IsolationPorts {
  readonly rpc: Parameters<typeof checkIsolation>[0];
  readonly scheduler: Scheduler;
  /** Bound to this connection's transport and a current host-fenced effect context. */
  readonly decline: (id: RpcId, response: McpServerElicitationRequestResponse) => Promise<OpResult<unknown>>;
  /** Requests lane-host shutdown; it must not throw or wait for process exit. */
  readonly stop: (reason: "isolation_broken" | "isolation_check_failed") => void;
}

function dangerous(envelope: Envelope): boolean {
  if (envelope.kind === "request") return envelope.method === "mcpServer/elicitation/request";
  if (envelope.kind !== "notification") return false;
  if (
    [
      "hook/started",
      "hook/completed",
      "item/mcpToolCall/progress",
      "mcpServer/startupStatus/updated",
      "autoApprovalReview/strictReviewRequired",
      "thread/settings/updated",
      "skills/changed",
    ].includes(envelope.method) ||
    envelope.method.startsWith("item/autoApprovalReview/")
  )
    return true;
  if (envelope.method !== "item/started" && envelope.method !== "item/completed") return false;
  const item = isPlainObject(envelope.params) ? envelope.params["item"] : undefined;
  return isPlainObject(item) && (item["type"] === "mcpToolCall" || item["type"] === "hookPrompt");
}

/** One connection, one thread. Broken isolation cannot be reset by a late query result. */
export class IsolationGate {
  readonly #ports: IsolationPorts;
  readonly #cwd: string;
  #phase: "new" | "checking_before" | "before" | "checking_after" | "ready" | "broken" = "new";
  #stopRequested = false;
  readonly #declined = new Set<RpcId>();

  constructor(ports: IsolationPorts, cwd: string) {
    this.#ports = ports;
    this.#cwd = cwd;
  }

  get ready(): boolean {
    return this.#phase === "ready";
  }

  async beforeThread(): Promise<OpResult<true>> {
    if (this.#phase !== "new") return refuse("not_ready", "isolation_sequence_invalid");
    this.#phase = "checking_before";
    const account = await accountReady(this.#ports.rpc);
    if (!account.ok) return this.#failed(account);
    if (this.#broken()) return refuse("not_ready", "isolation_broken");
    const checked = await checkIsolation(this.#ports.rpc, this.#cwd);
    if (!checked.ok) return this.#failed(checked);
    if (this.#broken()) return refuse("not_ready", "isolation_broken");
    this.#phase = "before";
    return { ok: true, value: true };
  }

  async afterThread(threadId: string): Promise<OpResult<true>> {
    if (this.#phase !== "before" || threadId.length === 0) return refuse("not_ready", "isolation_sequence_invalid");
    this.#phase = "checking_after";
    const checked = await checkIsolation(this.#ports.rpc, this.#cwd, threadId);
    if (!checked.ok) return this.#failed(checked);
    if (this.#broken()) return refuse("not_ready", "isolation_broken");
    this.#phase = "ready";
    return { ok: true, value: true };
  }

  /** State is fenced synchronously, before the first await. No event payload enters diagnostics. */
  async observe(envelope: Envelope): Promise<boolean> {
    if (!dangerous(envelope)) return false;
    this.#phase = "broken";
    if (envelope.kind !== "request") {
      this.#stop("isolation_broken");
      return true;
    }
    if (this.#declined.has(envelope.id)) return true;
    this.#declined.add(envelope.id);
    const expired = Promise.withResolvers<void>();
    const cancel = this.#ports.scheduler.after(1000, () => expired.resolve());
    try {
      const declined = this.#ports.decline(envelope.id, { action: "decline", content: null, _meta: null });
      await Promise.race([declined, expired.promise]);
    } catch {
      // Delivery is unknown; never retry a response after a lost host-write receipt.
    } finally {
      cancel();
      this.#stop("isolation_broken");
    }
    return true;
  }

  #broken(): boolean {
    return this.#phase === "broken";
  }

  #failed(result: OpResult<never>): OpResult<never> {
    this.#phase = "broken";
    this.#stop("isolation_check_failed");
    return result;
  }

  #stop(reason: "isolation_broken" | "isolation_check_failed"): void {
    if (this.#stopRequested) return;
    this.#stopRequested = true;
    this.#ports.stop(reason);
  }
}
