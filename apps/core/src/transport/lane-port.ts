import type { CoreToLaneFrame, LaneHostFrame } from "@talktalk/protocol";

import type { Principal } from "./auth.ts";
import type { HelperConnection } from "./helper-fences.ts";

export type HelperPrincipal = Extract<Principal, { kind: "helper" }> & { readonly connection: HelperConnection };

/** Shared contract keeps the ordered ingress and independent calls free of cyclic imports. */
export interface LaneHooks {
  laneWelcome(
    actor: HelperPrincipal,
    hello: Omit<Extract<LaneHostFrame, { type: "lane.hello" }>, "laneToken">,
  ): Promise<number>;
  lane(
    actor: HelperPrincipal,
    frame: Exclude<LaneHostFrame, { type: "lane.hello" }>,
    signal: AbortSignal,
  ): Promise<CoreToLaneFrame | undefined>;
}
