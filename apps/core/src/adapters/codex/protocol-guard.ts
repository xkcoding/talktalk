import type { Scheduler } from "@talktalk/protocol";

import type { EffectContext, SourceRef } from "../contract.ts";
import type { Envelope } from "./envelope.ts";
import type { CodexTransport } from "./transport.ts";

const REQUESTS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
]);
const NOTIFICATIONS = new Set([
  "thread/started",
  "turn/started",
  "turn/completed",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "turn/plan/updated",
  "thread/tokenUsage/updated",
  "serverRequest/resolved",
  "hook/started",
  "hook/completed",
  "error",
]);
type Request = Extract<Envelope, { kind: "request" }>;
interface GuardPorts {
  readonly scheduler: Scheduler;
  readonly transport: CodexTransport;
  /** Must supply a current durable host-fenced protocol response effect; never manufacture one here. */
  readonly context: (request: Request, source: SourceRef) => EffectContext | undefined;
  readonly onError: (source: SourceRef) => void;
  readonly diagnostic: (code: "unknown_notification") => void;
}

/** Unknown data is never echoed in diagnostics. Unsupported requests have a hard one-second bound. */
export class CodexProtocolGuard {
  readonly #ports: GuardPorts;
  #diagnostics = 0;
  constructor(ports: GuardPorts) {
    this.#ports = ports;
  }
  observe(frame: Envelope, source: SourceRef, deferError = false): boolean {
    if (frame.kind === "notification" && !NOTIFICATIONS.has(frame.method)) {
      if (this.#diagnostics++ < 64) this.#ports.diagnostic("unknown_notification");
      return false;
    }
    if (frame.kind !== "request" || REQUESTS.has(frame.method)) return true;
    void this.reject(frame, source, deferError);
    return false;
  }
  readonly #pending = new Set<Promise<void>>();
  drain(): Promise<unknown> {
    return Promise.all(this.#pending);
  }
  reject(frame: Request, source: SourceRef, deferError = false): Promise<void> {
    const pending = this.#reject(frame, source, deferError);
    this.#pending.add(pending);
    void pending.then(() => this.#pending.delete(pending));
    return pending;
  }
  async #reject(frame: Request, source: SourceRef, deferError: boolean): Promise<void> {
    if (!deferError) this.#ports.onError(source);
    const expired = Promise.withResolvers<void>();
    const timeout = this.#ports.scheduler.after(1000, () => {
      this.#ports.transport.close("unsupported_request_timeout");
      expired.resolve();
    });
    try {
      const ctx = this.#ports.context(frame, source);
      if (ctx === undefined) {
        this.#ports.transport.close("unsupported_request_context_missing");
        return;
      }
      const result =
        frame.method === "mcpServer/elicitation/request"
          ? { action: "decline", content: null, _meta: null }
          : frame.method === "item/permissions/requestApproval"
            ? { permissions: {}, scope: "turn" }
            : frame.method === "item/tool/requestUserInput"
              ? { answers: {} }
              : { decision: "decline" };
      await Promise.race([
        REQUESTS.has(frame.method)
          ? this.#ports.transport.respond(frame.id, result, ctx)
          : this.#ports.transport.rejectUnknown(frame.id, ctx),
        expired.promise,
      ]);
    } catch {
      // Unknown delivery is never retried.
    } finally {
      timeout();
      this.#ports.transport.close("server_request_refused");
    }
  }
}
