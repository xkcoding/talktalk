import { virtualClock } from "../../../../../packages/testkit/src/agents/ports.ts";
import type { AgentEvent, InstanceConfig, SourceRef, StartRequest } from "../contract.ts";
import { connectionFixture, contractPlan } from "./contract-fixture.test.ts";
import { CodexDriver, type DriverBinding } from "./driver.ts";
import type { RequestSnapshot } from "./request-state.ts";

export function driverFixture(version = "0.177.3", initializedVersion = version) {
  const h = connectionFixture(initializedVersion),
    identity = h.connection.identity;
  let saved: RequestSnapshot | undefined,
    offset = 0,
    launches = 0;
  const commands: { executable: string; argv: readonly string[] }[] = [],
    events: AgentEvent[] = [];
  const instance: InstanceConfig = {
    instanceId: identity.instanceId,
    driver: "codex",
    executablePath: "/approved/codex",
  };
  const request: StartRequest = {
    instance,
    identity,
    onEvent: (e) => events.push(e),
    ports: {
      clock: virtualClock(h.scheduler),
      write: h.connection.write,
      laneControl: {
        agentRealPath: "/approved/codex",
        commandProcesses: () => Promise.resolve([]),
        killCommandTree: () => Promise.resolve({ killed: 0, pids: [] }),
      },
    },
  };
  const source = (): SourceRef => ({
    kind: "journal",
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset: ++offset,
  });
  const binding: DriverBinding = {
    context: {
      identity,
      cwd: contractPlan.cwd,
      profile: {
        validated: true,
        laneId: identity.laneId,
        connEpoch: identity.connEpoch,
        agentRealPath: "/approved/codex",
      },
      env: { HOME: "/owner", PATH: "/usr/bin", TMPDIR: "/workspace/tmp" },
    },
    mandate: { cwd: contractPlan.cwd, approvalPolicy: "untrusted" },
    installed: true,
    loggedIn: true,
    journalRedactionInstalled: true,
    scheduler: h.scheduler,
    store: {
      load: () => Promise.resolve(saved),
      commit: (revision, next) => {
        if (revision !== (saved?.revision ?? 0)) return Promise.resolve(false);
        saved = structuredClone(next);
        return Promise.resolve(true);
      },
    },
    redact: Object.assign((text: string) => text, {
      stream: () => ({
        push: (text: string) => ({ ok: true as const, value: text }),
        end: () => ({ ok: true as const, value: "" }),
        cancel: () => {},
      }),
    }),
    decisions: {
      current: () => Promise.resolve(true),
      authorize: () => Promise.resolve({ ok: true, value: { kind: "decision", by: "owner", decision: "accept" } }),
    },
    evidence: (entry, ctx) =>
      Promise.resolve({
        requestKey: entry.requestKey,
        outboxId: ctx.outboxId,
        claimEpoch: ctx.claimEpoch,
        requestVersion: entry.requestVersion,
        source: source(),
      }),
    effect: (id) => h.connection.effect(id),
    matchesAuthorizedAnswer: () => Promise.resolve(true),
    supersedeQueued: () => Promise.resolve({ ok: true, value: true }),
    stop: () => {
      void h.connection.stop();
    },
    subscribe: (line, end) => h.connection.subscribe((value) => line(value, source()), end),
    launch: () => {
      launches++;
      return Promise.resolve();
    },
    inspect: (command) => {
      commands.push(command);
      return Promise.resolve({ exitCode: 0, stdout: command.argv[0] === "--version" ? `codex-cli ${version}` : "[]" });
    },
  };
  const driver = new CodexDriver({ probe: () => Promise.resolve(binding), bind: () => Promise.resolve(binding) });
  return { ...h, driver, binding, request, commands, events, launches: () => launches };
}
