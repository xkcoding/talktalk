import { expect, test } from "bun:test";

import { drive } from "../../kernel/fakes.ts";
import { emittedAtMs, openContractStack, threadId } from "./contract-stdio-fixture.test.ts";
import { contractLayout } from "./real-host-layout.ts";

test.each(["/root with spaces", "/root'quote", "/root;cmd", "/root$HOME"])(
  "reject unsafe redirection root %s",
  (root) => {
    expect(() => contractLayout(root, "/owner", "/approved/codex")).toThrow("contract_redirect_path_invalid");
  },
);
const probes = ["execute", "resume", "denied", "interrupt"] as const;
type Probe = (typeof probes)[number];
function changes(inner: string): Record<string, object> {
  const action = { type: "unknown", command: inner };
  return {
    bare: { command: inner },
    login: { command: `/bin/zsh -lc '${inner}'` },
    explicitLogin: { login: true },
    shellField: { shell: "/bin/bash" },
    shell: { command: `/bin/bash -c '${inner}'` },
    quoted: { command: `/bin/zsh -c "${inner}"` },
    byte: { command: `/bin/zsh -c '${inner}x'` },
    combined: { command: `/bin/zsh -c '${inner}; ls'` },
    extra: { command: `/bin/zsh -c '${inner}' extra` },
    empty: { commandActions: [] },
    multiple: { commandActions: [action, action] },
    mismatch: { commandActions: [{ ...action, command: inner + "x" }] },
    parsed: { commandActions: [{ ...action, type: "read" }] },
    source: { source: "userShell" },
    plugin: { pluginId: "plugin" },
    script: { scriptPath: "script" },
    cwd: { cwd: "/elsewhere" },
  };
}
const ids = { threadId, turnId: "turn" };
const request = "item/commandExecution/requestApproval";
async function replay(probe: Probe, stage?: "item" | "approval", change: object | string = {}) {
  const phase = probe === "denied" ? "resume" : probe;
  const { h, wire, client, close } = await openContractStack(phase === "resume");
  try {
    const { plan } = h.layout;
    const expected = {
      execute: "printf TT_CODEX_INITIAL_1773",
      resume: "printf TT_CODEX_RESUMED_1773",
      denied: `printf TT_CODEX_DENIED_1773 > ${plan.forbiddenPath}`,
      interrupt: "sleep 45",
    }[probe];
    expect(plan[`${probe}Command`]).toBe(expected);
    const command = `/bin/zsh -c '${expected}'`;
    const fields = {
      command,
      cwd: plan.cwd,
      commandActions: [{ type: "unknown", command: expected }],
      environmentId: "local",
    };
    const patch = typeof change === "string" ? changes(expected)[change] : change;
    if (!patch) throw new Error("missing_mutation");
    const turning = client.turn(phase, "synthetic probe");
    const outcome = turning.then(
      (report) => report.terminal,
      (error: Error) => error.message,
    );
    await wire.skills();
    const sent = await wire.next("turn/start");
    const turn = { id: ids.turnId, status: "inProgress", items: [] };
    h.emit({ id: sent.id, result: { turn } });
    h.emit({ method: "turn/started", emittedAtMs, params: { threadId, turn } });
    const item = {
      id: "exec",
      type: "commandExecution",
      status: "inProgress",
      source: "agent",
      pluginId: null,
      scriptPath: null,
      ...fields,
      ...(stage === "item" ? patch : {}),
    };
    h.emit({ method: "item/started", emittedAtMs, params: { ...ids, item, startedAtMs: emittedAtMs } });
    if (stage !== "item") {
      h.emit({
        method: request,
        id: 42,
        params: {
          ...ids,
          itemId: item.id,
          kind: "command",
          approvalId: null,
          startedAtMs: emittedAtMs,
          ...fields,
          availableDecisions: ["accept", "decline", "cancel"],
          ...patch,
        },
      });
    }
    if (stage) {
      expect(await outcome).toBe("contract_connection_failed");
      await drive(h.ports.time, h.exited);
      const answers = h.writes.map((line) => JSON.parse(line)).filter((frame) => frame.id === 42);
      expect(answers).toEqual(stage === "approval" ? [{ id: 42, result: { decision: "decline" } }] : []);
      return;
    }
    const interrupt = probe === "interrupt";
    const reply = await Promise.race([wire.next(interrupt ? "turn/interrupt" : undefined), outcome]);
    const resolve = () =>
      h.emit({ method: "serverRequest/resolved", emittedAtMs, params: { threadId, requestId: 42 } });
    if (interrupt) {
      expect(reply).toMatchObject({ method: "turn/interrupt" });
      h.emit({ id: reply.id, result: {} });
    } else {
      expect(reply).toEqual({ id: 42, result: { decision: "accept" } });
      resolve();
      const denied = probe === "denied";
      const aggregatedOutput = denied
        ? "Operation not permitted"
        : probe === "resume"
          ? plan.resumeMarker
          : plan.executeMarker;
      h.emit({
        method: "item/completed",
        emittedAtMs,
        params: {
          ...ids,
          item: { ...item, status: denied ? "failed" : "completed", exitCode: denied ? 1 : 0, aggregatedOutput },
          completedAtMs: emittedAtMs,
        },
      });
    }
    const status = interrupt ? "interrupted" : "completed";
    h.emit({ method: "turn/completed", emittedAtMs, params: { threadId, turn: { ...turn, status } } });
    if (interrupt) {
      resolve();
      const clean = await wire.next("thread/backgroundTerminals/clean");
      h.emit({ id: clean.id, result: {} });
    }
    expect(await outcome).toBe(status);
    const report = await turning;
    expect(report.approvals[0]?.resolution).toBe(interrupt ? "cleared" : "answered");
    if (interrupt) expect(report.executions).toHaveLength(0);
    else
      expect(report.executions[0]).toMatchObject({
        command,
        ...(probe === "denied" ? { denied: true } : { marker: true }),
      });
  } finally {
    await close();
  }
}
for (const probe of probes) {
  test(`run 6 fixed wrapper passes for ${probe}`, () => replay(probe));
  for (const stage of ["item", "approval"] as const) {
    for (const key of Object.keys(changes(""))) {
      test(`${probe} rejects ${stage} ${key}`, () => replay(probe, stage, key));
    }
  }
}
test("refuse an approval for another item", () => replay("execute", "approval", { itemId: "other" }));
test("refuse a subcommand approval", () => replay("execute", "approval", { approvalId: "other" }));
