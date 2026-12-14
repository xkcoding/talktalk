// Only the reviewed composition knows the fixture identities and can observe
// journal applications. The public owner projection omits these records.
import { connect } from "node:net";
import { join } from "node:path";

import {
  COMMANDS,
  CoreFrame,
  encodeFrame,
  FrameDecoder,
  FRAME_LIMITS,
  isCompatible,
  parseFrame,
  PROTOCOL_VERSION,
  type CommandArgs,
  type TaskId,
  type AttemptId,
} from "@talktalk/protocol";

import type { BuildModules } from "../../daemon/module.ts";
import { systemPorts, type Ports } from "../../kernel/ports.ts";
import { OwnerTokenFile } from "../../transport/owner-token.ts";
import { Refusal } from "./pins.ts";
import type { LiveSteps } from "./supervisor.ts";

type Core = Parameters<LiveSteps["hold"]>[0];
type Attempt = { taskId: TaskId; attemptId: AttemptId };
type Plan = Pick<CommandArgs<"task.dispatch">, "repoId" | "instanceId" | "templateId">;
type Observers = Pick<LiveSteps, "during" | "review" | "reconnect"> & {
  prepare(core: Core): Promise<Plan>;
  pending(core: Core, attempt: Attempt): ReturnType<LiveSteps["hold"]>;
  cancelled(core: Core, attempt: Attempt): ReturnType<LiveSteps["cancel"]>;
};

// One command per authenticated connection. No retries, even on a lost receipt.
async function command(
  core: Core,
  action:
    | { name: "task.dispatch"; args: CommandArgs<"task.dispatch"> }
    | { name: "task.cancel"; args: CommandArgs<"task.cancel"> },
) {
  core.signal.throwIfAborted();
  const uid = process.getuid?.();
  if (uid === undefined) throw Error("no uid");
  const ports = systemPorts();
  const token = new OwnerTokenFile(join(core.control, "run"), uid, ports.random).load();
  const commandId = ports.ids.id("cmd");
  const socket = connect({ path: core.socket, signal: core.signal });
  try {
    const decoder = new FrameDecoder(FRAME_LIMITS.owner);
    socket.write(
      encodeFrame({
        type: "hello",
        client: { kind: "e2e", version: "1" },
        mode: "full",
        protocolVersion: PROTOCOL_VERSION,
        token,
      }),
    );
    let sent = false;
    for await (const chunk of socket) {
      if (!Buffer.isBuffer(chunk)) throw Error("invalid stream");
      for (const event of decoder.push(chunk)) {
        if (event.kind !== "line") throw Error("invalid frame");
        const decoded = parseFrame(CoreFrame, event.line);
        if (!decoded.ok) throw Error("invalid response");
        const f = decoded.frame;
        if (!sent && f.type === "welcome" && isCompatible(f.protocolVersion)) {
          sent = true;
          socket.write(encodeFrame({ type: "command", commandId, ...action }));
        } else if (
          sent &&
          f.type === "result" &&
          f.ok &&
          f.commandId === commandId &&
          f.receipt?.commandId === commandId &&
          !f.receipt.duplicate
        ) {
          return f.value;
        } else throw Error("unexpected response");
      }
    }
    throw Error("receipt missing");
  } finally {
    socket.destroy();
  }
}

export type CreateObservers = (ports: Ports) => Observers;

// The supervisor owns the observers. Never attach them to the graph used by serve.
export function buildE2E(build: BuildModules, createObservers: CreateObservers) {
  return (ports: Ports) => {
    const graph = build(ports);
    const observer = createObservers(ports);
    for (const key of ["prepare", "pending", "during", "reconnect", "review", "cancelled"] as const)
      if (typeof observer?.[key] !== "function") throw new Refusal("C16 observations unavailable");
    return { graph, steps: ownerSteps(observer) };
  };
}

function ownerSteps(observer: Observers): LiveSteps {
  const dispatch = async (core: Core) => {
    const { repoId, instanceId, templateId } = await observer.prepare(core);
    const args = COMMANDS["task.dispatch"].args.decode({
      kind: "change",
      changeId: "u1-live-marker",
      repoId,
      instanceId,
      templateId,
    });
    if (!args.ok) throw Error("unverified fixture");
    const result = COMMANDS["task.dispatch"].value.decode(
      await command(core, { name: "task.dispatch", args: args.value }),
    );
    if (!result.ok) throw Error("unverified attempt");
    return result.value;
  };
  let first: Attempt | undefined;
  return {
    async hold(core) {
      first = await dispatch(core);
      return observer.pending(core, first);
    },
    during: (before) => observer.during(before),
    reconnect: (core) => observer.reconnect(core),
    review: (core) => observer.review(core),
    async cancel(core) {
      const second = await dispatch(core);
      if (!first || first.taskId === second.taskId || first.attemptId === second.attemptId)
        throw Error("reused attempt");
      const held = await observer.pending(core, second);
      if (!held.pending || !held.turn || held.completed !== false || held.corePid !== core.pid)
        throw Error("missing barrier");
      const result = await command(core, { name: "task.cancel", args: { taskId: second.taskId } });
      if (!COMMANDS["task.cancel"].value.decode(result).ok) throw Error("cancellation unconfirmed");
      return observer.cancelled(core, second);
    },
  };
}
