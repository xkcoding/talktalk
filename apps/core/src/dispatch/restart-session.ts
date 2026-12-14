import type { AgentSession, EffectContext, SessionIdentity } from "../adapters/contract.ts";

function unsupported(): never {
  throw new Error("Unexpected fake session operation");
}

// Minimal C2 peer for process-death tests. All writes still originate in C11 executors.
export function restartSession(
  identity: SessionIdentity,
  write: (line: string, ctx: EffectContext) => Promise<void>,
): AgentSession {
  const transmit = async (id: number, method: string, ctx: EffectContext, text?: string) => {
    await write(JSON.stringify({ id, method, text }), ctx);
    return { ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } } as const;
  };
  return {
    identity,
    send: (input, ctx) => transmit(1, "turn/start", ctx, input.text),
    interrupt: (ctx) => transmit(2, "turn/interrupt", ctx),
    respond: unsupported,
    resume: unsupported,
    close: unsupported,
    snapshot: unsupported,
  };
}
