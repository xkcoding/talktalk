import { isIdOf, s, type CredentialId, type LaneId } from "@talktalk/protocol";

import { templateVersionInSnapshot, TEMPLATES_TOPIC } from "../authz/templates/store.ts";
import type { LaneEndpoint } from "../lanes/endpoint/endpoint.ts";
import type { LaneLaunch } from "../lanes/host/entry.ts";
import { startLane, type StartLaneRequest } from "../lanes/start.ts";
import { resolveLaneSecrets } from "../secrets/entitlement.ts";
import type { LaneSecretRequest, Entitlement } from "../secrets/entitlement.ts";
import { prepareLaneSecrets, type InjectionNotice, type InjectionProtection } from "../secrets/injection.ts";
import { credentialRef, type KeychainPort } from "../secrets/keychain-port.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { ExecutorResult, Registry } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { Writes } from "../store/types.ts";
import { matches, move } from "./domain/task-machine.ts";
import { decodeTask, update, type Current } from "./rows.ts";
import { fenceSchema, pendingSetup, uncertainSetup } from "./worktree.ts";

type Task = NonNullable<ReturnType<typeof decodeTask>>;
type LaunchSettings = {
  hostArgv: readonly string[];
  argv: readonly string[];
  coreSocket: string;
  user: string;
  ttShimDir?: string;
  profile: Omit<LaneLaunch["profile"], "worktree" | "laneId" | "branch" | "readPaths">;
};
type Ports = {
  store: Store;
  endpoint: LaneEndpoint;
  redactor: Redactor;
  keychain: KeychainPort;
  settings: (task: Task) => LaunchSettings;
  notify: (notice: InjectionNotice) => void;
};

function requestFor({ a, mandate, place }: Task): LaneSecretRequest {
  const { taskId, attemptId, generation } = a;
  return {
    taskId,
    attemptId,
    generation,
    mandateId: mandate.id,
    mandateVersion: mandate.version,
    templateId: mandate.template.id,
    templateVersion: mandate.template.version,
    purpose: "agent",
    destination: place.instanceId,
    bindings: mandate.scope.secrets.map(({ credentialId, envName }) => ({ ref: credentialRef(credentialId), envName })),
  };
}

// Re-read the owner-confirmed version, independently of the caller's bindings.
function authority(store: Store, request: LaneSecretRequest): Entitlement | undefined {
  const snapshot = store.snapshot(["tasks", "credentials", TEMPLATES_TOPIC]);
  const task = decodeTask(snapshot.rows.find((r) => r.entity === "task" && r.id === request.taskId));
  const repo = task?.row.fields["repoId"];
  if (!task || !isIdOf("repo", repo) || task.mandate.intent !== "explicit") return undefined;
  const template = templateVersionInSnapshot(snapshot, repo, "change", task.mandate.template.version);
  if (
    !template ||
    template.id !== task.mandate.template.id ||
    template.scope.secrets.some(
      (b) => !snapshot.rows.some((r) => r.entity === "credential" && r.id === b.credentialId && r.state === "valid"),
    )
  )
    return undefined;
  return {
    ...requestFor(task),
    source: "owner_template",
    state: "active",
    destinations: [task.place.instanceId],
    bindings: template.scope.secrets.map((b) => ({ envName: b.envName, ref: credentialRef(b.credentialId) })),
  };
}

function build(task: Task, settings: LaunchSettings, store: Store): StartLaneRequest {
  const { a, place, mandate } = task;
  const { taskId, attemptId, generation, laneId } = a;
  const profile = {
    ...settings.profile,
    laneId,
    branch: place.branch,
    worktree: place.worktreePath,
    readPaths: mandate.scope.readPaths
      .filter((p) => p !== place.worktreePath + "/**")
      .map((p) => p.replace(/\/\*\*$/, "")),
  };
  const launch: LaneLaunch = {
    profile,
    user: settings.user,
    allowHosts: mandate.scope.network.hosts,
    sandboxPolicy: "externalSandbox",
    ...(settings.ttShimDir ? { ttShimDir: settings.ttShimDir } : {}),
  };
  return {
    hostArgv: settings.hostArgv,
    hostEnv: { PATH: "/usr/bin:/bin" },
    agentRealPath: profile.agentRealPath,
    random: store.ports.random,
    envelope: {
      taskId,
      attemptId,
      generation,
      laneId,
      controlDir: profile.controlDir,
      coreSocket: settings.coreSocket,
      agent: { argv: settings.argv, cwd: place.worktreePath, env: {} },
      secrets: {},
      launch: { ...launch },
    },
  };
}

export class LaneStarts {
  readonly masks = new Map<LaneId, InjectionProtection>();
  readonly ports: Ports;
  constructor(ports: Ports) {
    this.ports = ports;
  }
  readonly restored = new Map<LaneId, (() => void)[]>();
  restore(task: Task) {
    const id = task.a.laneId;
    if (this.restored.has(id) || this.masks.has(id)) return true;
    const values = resolveLaneSecrets(requestFor(task), this.ports.keychain, (req) => authority(this.ports.store, req));
    if (!values.ok) return false;
    const releases: (() => void)[] = [];
    try {
      values.value.visit((_binding, value) => {
        releases.push(this.ports.redactor.register(value));
      });
      this.restored.set(id, releases);
      return true;
    } catch {
      for (const release of releases) release();
      return false;
    } finally {
      values.value.dispose();
    }
  }
  release(id: LaneId) {
    for (const release of this.restored.get(id) ?? []) release();
    this.restored.delete(id);
    if (this.masks.get(id)?.closeStreams()) this.masks.delete(id);
  }
  async alive(id: LaneId) {
    const status = await this.ports.endpoint.probe(id, 3000);
    return status?.laneId === id && status.agentRunning ? status : undefined;
  }
  async start(payload: unknown): Promise<ExecutorResult> {
    const { store, endpoint, keychain, notify, redactor } = this.ports;
    const proof = fenceSchema.decode(payload);
    const task = proof.ok && decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === proof.value.taskId));
    if (!proof.ok || !task || !matches(task.a, proof.value) || task.a.state !== "queued")
      return { kind: "failed", error: "stale_generation" };
    const launch = build(task, this.ports.settings(task), store);
    let failed: CredentialId | undefined;
    const tracked: KeychainPort = {
      read: (ref, ctx) => {
        const read = keychain.read(ref, ctx);
        if (!read.ok) failed = ref.credentialId;
        return read;
      },
      create: keychain.create.bind(keychain),
      replace: keychain.replace.bind(keychain),
      remove: keychain.remove.bind(keychain),
      reconcile: keychain.reconcile.bind(keychain),
    };
    const prepared = prepareLaneSecrets(requestFor(task), {
      keychain: tracked,
      notify,
      redactor,
      fence: (req) => {
        const current = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === req.taskId));
        return current && matches(current.a, task.a) ? authority(store, req) : undefined;
      },
    });
    if (!prepared.ok) return { kind: "failed", error: failed ?? "credential_unavailable" };
    const { laneId } = task.a;
    let spawned: ReturnType<typeof startLane> | undefined;
    const ready = Promise.withResolvers<boolean>();
    const off = endpoint.onEvent((e) => {
      if (e.laneId === laneId && e.kind === "connected") ready.resolve(e.hello.agentPid !== null);
    });
    const cancel = store.ports.scheduler.after(15000, () => ready.resolve(false));
    try {
      const outcome = prepared.value.consume({
        register: (secrets) => ({ identity: secrets.request, closeStreams: () => {} }),
        start: (_req, secrets, fence) => {
          if (!fence()) return "refused";
          // C7 consumes the one-shot stdin envelope synchronously before its first await.
          spawned = startLane({ ...launch, envelope: { ...launch.envelope, secrets } });
          return "started";
        },
      });
      if (!outcome.ok || outcome.value.status === "refused") return { kind: "failed", error: "credential_unavailable" };
      this.masks.set(laneId, outcome.value.protection);
      if (!spawned || outcome.value.status === "unknown") return { kind: "ambiguous" };
      await spawned;
      if (!(await ready.promise))
        return endpoint.connected(laneId) ? { kind: "failed", error: "agent_start" } : { kind: "ambiguous" };
      const status = await this.alive(laneId);
      return status ? { kind: "completed", value: { connEpoch: status.connEpoch } } : { kind: "ambiguous" };
    } catch {
      return { kind: "ambiguous" };
    } finally {
      cancel();
      off();
    }
  }
}

export function registerHost(
  registry: Registry,
  starts: Pick<LaneStarts, "start" | "alive">,
  ready: (task: Current, epoch: number) => Writes,
) {
  registry.registerEffect({
    type: "dispatch.host",
    class: "probeable",
    deadlineMs: 30000,
    probe: {
      maxErrors: 1,
      run: async (e) => {
        const parsed = s.object({ laneId: s.id("lane") }).decode(e.payload);
        return parsed.ok && (await starts.alive(parsed.value.laneId))
          ? { kind: "confirmed" }
          : { kind: "not_confirmed" };
      },
    },
    onUnknown: uncertainSetup,
    onResult(ctx, row, result) {
      const t = pendingSetup(ctx, row);
      if (!t) return {};
      if (result.kind === "completed") {
        const status = s.object({ connEpoch: s.int({ min: 1 }) }).decode(result.value);
        return status.ok ? ready(t, status.value.connEpoch) : uncertainSetup(ctx, row);
      }
      const failure = result.kind === "failed" ? result.error : undefined;
      const writes = update(t, move(t.a, "failed", "agent_start"), "rule:dispatch.host", { failure });
      const credential = isIdOf("cred", failure) && ctx.get("credential", failure);
      if (!credential || credential.state !== "valid") return writes;
      return {
        ...writes,
        changes: [
          ...(writes.changes ?? []),
          {
            op: "update",
            entity: "credential",
            id: credential.id,
            expectedVersion: credential.version,
            state: "invalid",
            decider: "rule:dispatch.credential",
          },
        ],
      };
    },
  });
  registry.registerExecutor("dispatch.host", async (e) => starts.start(e.payload));
}
