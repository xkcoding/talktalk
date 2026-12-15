import type { EffectId } from "@talktalk/protocol";

interface ForwardWrite {
  readonly outboxId: EffectId;
  readonly claimEpoch: number;
}

/** Synchronous boundaries of a journaled write. The agent line stays private to the host. */
export interface ForwardHooks {
  /** The out record is durable and the agent has received no bytes yet. */
  beforeForward(write: ForwardWrite): void;
  /** The stdin write and flush succeeded and the result has not been sent to the core. */
  afterForward(write: ForwardWrite): void;
}

export const NO_FORWARD_HOOKS: ForwardHooks = Object.freeze({
  beforeForward: () => undefined,
  afterForward: () => undefined,
});
