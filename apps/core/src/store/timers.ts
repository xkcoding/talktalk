// Durable timers (design.md D9; INV-STORE-011): `timers(id, kind, subject, dueAt, armed, fired)`.
// Firing is the command `timer.fired` whose command id is derived from the timer id, so its
// receipt makes it once-only across restarts; the handler also checks `armed` and `fired`.
import { createHash } from "node:crypto";

import type { CommandId } from "@talktalk/protocol";

import type { InternalHandler } from "./commit.ts";
import type { Registry } from "./registry.ts";
import { mergeWrites } from "./writes.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `cmd_<26 Crockford characters of sha256(timer id)>`: the same id on every boot. */
export function timerCommandId(timerId: string): CommandId {
  const digest = createHash("sha256").update(`timer.fired:${timerId}`).digest();
  let body = "";
  for (let i = 0; i < 26; i += 1) body += CROCKFORD.charAt((digest[i] ?? 0) % 32);
  return `cmd_${body}`;
}

export function timerFiredHandler(registry: Registry, timerId: string): InternalHandler<{ readonly fired: boolean }> {
  return (ctx) => {
    const timer = ctx.timer(timerId);
    if (timer === undefined || !timer.armed || timer.fired) return { result: { fired: false } };
    const own = {
      audit: [
        {
          entity: "timer",
          id: timerId,
          from: "armed",
          to: "fired",
          decider: "code:store.timers",
          refs: { kind: timer.kind, subject: timer.subject },
        },
      ],
    };
    const handler = registry.timerHandler(timer.kind);
    const writes = handler === undefined ? own : mergeWrites(own, handler(ctx, timer));
    return { result: { fired: true }, ...writes, firedTimers: [timerId] };
  };
}
