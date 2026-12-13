import { encodeRequestKey } from "@talktalk/protocol";

import type { EventOf, SessionIdentity } from "../../../adapters/contract.ts";
import { registerAuthz } from "../../../authz/register.ts";
import { mandateWith, tid } from "../../../authz/testing/builders.ts";
import type { LaneEndpoint } from "../../../lanes/endpoint/endpoint.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import type { Store } from "../../../store/store.ts";
import { fakeStore, fixtureRegistry } from "../../../store/testing/fixture.ts";
import type { ReadContext, Writes } from "../../../store/types.ts";
import { registerInbox } from "../decide/attention.ts";
import { registerGate } from "../decide/gate.ts";
import { registerApprovals } from "../decide/owner.ts";
import { registerDelivery, type Connection } from "../delivery/failure.ts";
import { registerExpiry } from "../expiry/timer.ts";
import { registerQuestions } from "../questions/register.ts";
import { registerRequests } from "../requests/intake.ts";
import { registerMandates } from "../supersede/mandate.ts";

export const origin: SessionIdentity = {
  taskId: tid("task", 1),
  attemptId: tid("attempt", 1),
  laneId: tid("lane", 1),
  instanceId: tid("agent", 1),
  generation: 1,
  connEpoch: 1,
};
export function opened(rpcId: number | string = 41, o = origin): EventOf<"request.opened"> {
  const { laneId, connEpoch } = o;
  return {
    type: "request.opened",
    origin: o,
    source: { kind: "journal", laneId, connEpoch, journalOffset: 2 },
    observedAt: "2026-12-10T12:00:00.000Z",
    threadId: "thread",
    turnId: "turn",
    itemId: "item_" + rpcId,
    requestKey: encodeRequestKey(laneId, connEpoch, rpcId),
    request: { laneId, connEpoch, rpcId },
    method: "item/commandExecution/requestApproval",
    kind: "approval",
    action: { kind: "exec" },
  };
}
export function setupRelay(
  connection: Connection = () => undefined,
  endpoint: Pick<LaneEndpoint, "deliver"> = {
    async deliver() {
      return "no_waiter";
    },
  },
) {
  const setup = fixtureRegistry();
  setup.registry.registerEffect({ type: "agent.interrupt", class: "idempotent", deadlineMs: 15000 });
  registerRequests(setup.registry);
  registerApprovals(setup.registry);
  registerExpiry(setup.registry);
  registerQuestions(setup.registry, endpoint);
  registerInbox(setup.registry, new Redactor());
  registerGate(setup.registry);
  registerMandates(setup.registry, new Redactor());
  registerAuthz(setup.registry);
  registerDelivery(setup.registry, connection);
  return setup;
}
export async function fixture(
  connection?: Connection,
  path?: string,
  volatile = false,
  endpoint?: Pick<LaneEndpoint, "deliver">,
) {
  const h = fakeStore(23, { volatile, fixture: setupRelay(connection, endpoint), ...(path ? { path } : {}) });
  await apply(h.store, () => ({
    changes: [
      {
        op: "insert",
        entity: "task",
        id: origin.taskId,
        state: "running",
        fields: {
          ...origin,
          mandate: mandateWith({ exec: { allow: [["pwd"]], deny: [["echo"]] } }),
          controlVersion: 1,
          changeId: "sample",
          agent: "Codex",
        },
        decider: "owner",
      },
    ],
  }));
  return h;
}
export async function apply(store: Store, handler: (ctx: ReadContext) => Writes) {
  const result = await store.commit(
    { commandId: store.ports.ids.id("cmd"), name: "journal.apply", actor: "module:lanes", args: {} },
    (ctx) => ({ result: null, ...handler(ctx) }),
  );
  if (!result.ok) throw Error(JSON.stringify(result.error));
  return result.receipt;
}
