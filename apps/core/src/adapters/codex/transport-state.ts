import type { RpcId } from "@talktalk/protocol";

import type { SessionIdentity } from "../contract.ts";
import { validId } from "./envelope.ts";
import { sameSession } from "./request-state.ts";
export type ServerState = "pending" | "sending" | "sent" | "unknown";
export interface TransportCheckpoint {
  readonly identity: SessionIdentity;
  readonly initialized: boolean;
  readonly partial: boolean;
  readonly nextId: number;
  readonly usedClientIds: readonly RpcId[];
  readonly pendingClientIds: readonly RpcId[];
  readonly servers: readonly { readonly id: RpcId; readonly state: ServerState }[];
}
export function validTransportCheckpoint(saved: TransportCheckpoint, identity: SessionIdentity): boolean {
  return (
    sameSession(saved.identity, identity) &&
    saved.initialized &&
    !saved.partial &&
    Number.isSafeInteger(saved.nextId) &&
    saved.nextId >= 1 &&
    saved.nextId <= 100_000 &&
    saved.usedClientIds.length <= 100_000 &&
    saved.pendingClientIds.length <= 1024 &&
    saved.servers.length <= 1024 &&
    saved.usedClientIds.every(validId) &&
    new Set(saved.usedClientIds).size === saved.usedClientIds.length &&
    saved.pendingClientIds.every((id) => saved.usedClientIds.includes(id)) &&
    new Set(saved.pendingClientIds).size === saved.pendingClientIds.length &&
    saved.servers.every(
      (entry) => validId(entry.id) && ["pending", "sending", "sent", "unknown"].includes(entry.state),
    ) &&
    new Set(saved.servers.map((entry) => entry.id)).size === saved.servers.length
  );
}
