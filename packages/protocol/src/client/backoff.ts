// Reconnect and heartbeat timing of the client transport library (design.md D10).

export const RECONNECT = {
  initialMs: 250,
  factor: 2,
  capMs: 5000,
  /** Consecutive failed attempts after which the state is `disconnected`. */
  failuresUntilDisconnected: 3,
} as const;

export const HEARTBEAT = {
  /** Send `ping` after this long without an inbound frame. */
  idleMs: 10_000,
  /** No frame within this long after a `ping`: the connection is lost. */
  pongTimeoutMs: 3000,
} as const;

/** Delay before reconnect attempt `n` (0-based): 250, 500, 1000, 2000, 4000, then 5000 ms. */
export function backoffDelay(attempt: number): number {
  return Math.min(RECONNECT.initialMs * RECONNECT.factor ** Math.max(0, attempt), RECONNECT.capMs);
}
