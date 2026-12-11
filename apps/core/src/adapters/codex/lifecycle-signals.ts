import type { SourceRef, LifecycleSnapshot } from "../contract.ts";
import type { EventBody } from "./content-events.ts";
import type { Envelope } from "./envelope.ts";
import { validJournalSource } from "./journal-rpc.ts";
import type { LifecycleOptions } from "./lifecycle-options.ts";
export function exitEvent(code: number | null, signal: string | null, snapshot: LifecycleSnapshot): EventBody {
  return {
    type: "process.exited",
    code: code !== null && Number.isSafeInteger(code) ? code : null,
    signal: signal === null ? null : /^SIG[A-Z0-9]{1,10}$/.test(signal) ? signal : "unknown",
    ...(snapshot.activeTurnId === undefined ? {} : { activeTurnId: snapshot.activeTurnId }),
    openItems: snapshot.openItems,
  };
}

export function emitLifecycle(options: LifecycleOptions, source: SourceRef, vendor: string, body: EventBody): void {
  options.onEvent({ ...body, origin: options.identity, observedAt: options.clock.now(), source, vendor });
}

export async function fenceIsolation(
  options: LifecycleOptions,
  envelope: Envelope,
  source: SourceRef,
  fail: (detail: string) => void,
): Promise<void> {
  if (!validJournalSource(source, options.identity)) return;
  try {
    if (await options.isolation.observe(envelope)) fail("isolation_broken");
  } catch {
    fail("isolation_observer_failed");
  }
}
