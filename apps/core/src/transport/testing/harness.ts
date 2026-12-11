import { PROTOCOL_VERSION, encodeFrame, type ClientFrame, type Infer, type LaneHostFrame } from "@talktalk/protocol";

import { fakePorts } from "../../kernel/fakes.ts";
import { Authenticator } from "../auth.ts";
import type { HelperRegistration, Helpers } from "../helper-registry.ts";
import { Ingress, type IngressHooks, type IngressOptions, type WireFrame } from "../ingress.ts";
import { tokenVerifier } from "../token.ts";

/** All identities/tokens here are deterministic synthetic fixtures. */
export function harness(endpoint: "owner" | "helper" = "owner", overrides: Partial<IngressHooks> = {}, seed = 1) {
  const ports = fakePorts(seed);
  const ownerToken = "ab".repeat(32),
    helperToken = "cd".repeat(32);
  const peer = { uid: 501, pid: 80, sandbox: "clear" as const };
  const laneId = ports.ids.id("lane");
  const registration: HelperRegistration = {
    laneId,
    taskId: ports.ids.id("task"),
    attemptId: ports.ids.id("attempt"),
    generation: 1,
    hostPid: peer.pid,
    uid: peer.uid,
    expiresAt: ports.clock.wallMs() + 60_000,
    verifier: tokenVerifier("helper", helperToken),
  };
  const rows = new Map([[registration.laneId, registration]]);
  const helpers: Helpers = { read: (id) => Promise.resolve(rows.get(id)), watch: () => () => {} };
  const auth = new Authenticator(peer.uid, ownerToken, helpers, ports);
  const sent: WireFrame[] = [],
    commands: unknown[] = [],
    subscriptions: unknown[] = [],
    lanes: unknown[] = [];
  let closes = 0;
  const hooks: IngressHooks = {
    safe: (value) => !JSON.stringify(value).includes("private-fixture"),
    send: (frame) => {
      sent.push(frame);
    },
    close: () => {
      closes += 1;
    },
    command: (actor, commandId, command) => {
      commands.push({ actor, commandId, ...command });
      return Promise.resolve({
        type: "result",
        commandId,
        ok: true,
        receipt: { commandId, seq: 1, at: ports.clock.now(), duplicate: false },
        value: {},
      });
    },
    subscribe: (frame) => {
      subscriptions.push(frame);
    },
    unsubscribe: () => {},
    laneWelcome: () => Promise.resolve(-1),
    lane: (actor, frame) => {
      lanes.push({ actor, frame });
      return Promise.resolve(undefined);
    },
    disconnected: () => {},
    ...overrides,
  };
  const options: IngressOptions = {
    connectionId: ports.ids.next(),
    endpoint,
    peer,
    auth,
    ports,
    bootId: ports.ids.id("boot"),
    coreVersion: "0.1.0",
    hooks,
  };
  const connection = new Ingress(options);
  const ownerHello: Extract<ClientFrame, { type: "hello" }> = {
    type: "hello",
    client: { kind: "shell", version: "0.1.0" },
    mode: "full",
    protocolVersion: PROTOCOL_VERSION,
    token: ownerToken,
  };
  const laneHello: Extract<Infer<typeof LaneHostFrame>, { type: "lane.hello" }> = {
    type: "lane.hello",
    laneId,
    laneToken: helperToken,
    hostPid: peer.pid,
    agentPid: null,
    connEpoch: 1,
    journalHead: -1,
    protocolVersion: PROTOCOL_VERSION,
  };
  const send = (frame: unknown) => connection.receive(Buffer.from(encodeFrame(frame)));
  const hello = () => send(endpoint === "owner" ? ownerHello : laneHello);
  const command = () => ({
    type: "command",
    commandId: ports.ids.id("cmd"),
    name: "task.cancel",
    args: { taskId: registration.taskId },
  });
  return {
    connection,
    ports,
    sent,
    commands,
    subscriptions,
    lanes,
    options,
    hooks,
    rows,
    auth,
    registration,
    ownerHello,
    laneHello,
    send,
    hello,
    command,
    closes: () => closes,
  };
}
