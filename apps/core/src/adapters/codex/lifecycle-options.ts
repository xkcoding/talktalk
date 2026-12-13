import type { Clock } from "@talktalk/protocol";

import type { AgentEvent, Capabilities, SessionIdentity } from "../contract.ts";
import type { Redact } from "./content-events.ts";
import type { DriverReadiness } from "./driver-readiness.ts";
import type { IsolationGate } from "./isolation-gate.ts";
import type { LifecycleRpc } from "./journal-rpc.ts";
import type { CodexPolicy } from "./policy.ts";
export interface LifecycleOptions {
  readonly identity: SessionIdentity;
  readonly clock: Clock;
  readonly policy: CodexPolicy;
  readonly rpc: LifecycleRpc;
  readonly isolation: Pick<IsolationGate, "beforeThread" | "afterThread" | "observe" | "ready"> &
    Partial<Pick<IsolationGate, "expectTurn" | "checkpointSettings" | "restoreSettings">>;
  readonly readiness: DriverReadiness;
  readonly capabilities: Capabilities;
  readonly redact: Redact;
  readonly onEvent: (event: AgentEvent) => void;
}
