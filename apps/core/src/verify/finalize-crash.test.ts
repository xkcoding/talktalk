import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

import { tid } from "../authz/testing/builders.ts";
import { runRecovery } from "../store/recovery.ts";
import { Store } from "../store/store.ts";
import { fakeStore } from "../store/testing/fixture.ts";
import { sequence, finalizeSequence, registerSteps, type Step, type FinalPort } from "./finalize.ts";
import { restartFinal } from "./journey.ts";

const job = {
  taskId: tid("task", 1),
  evidenceRef: tid("evidence", 1),
  name: "final:example",
  tip: "a".repeat(40),
  target: "b".repeat(40),
  preconditions: [],
};
test.each(sequence)(
  "INV-FINAL-004 crash before and after %s across SQLite restart",
  async (step) => {
    for (const when of ["before", "after"]) {
      const { store, ports, path, registry } = fakeStore();
      const applied: Step[] = [];
      const port: FinalPort = {
        check: async () => true,
        run: async (stage) => {
          applied.push(stage.step);
          return { status: "ok" };
        },
        probe: async (stage) => (applied.includes(stage.step) ? { status: "ok" } : undefined),
      };
      registerSteps(registry, port.probe);
      await runRecovery(store);
      const cleanup = step === "cleanup";
      if (cleanup) expect((await finalizeSequence(store, job, port)).status).toBe("ok");
      const interrupted = await finalizeSequence(store, { ...job, cleanup }, port, (s, time) => {
        if (s === step && time === when) throw Error("injected");
      }).catch((error: unknown) => error);
      expect(interrupted).toBeInstanceOf(Error);
      expect(store.outbox.inFlight().map((r) => r.type)).toEqual(["verification.final"]);
      store.close();
      const restored = Store.open({ path, ports, registry });
      try {
        await runRecovery(restored);
        const resumed = await finalizeSequence(restored, { ...job, cleanup }, port);
        expect(resumed.status).toBe(when === "before" ? "unknown" : "ok");
        expect(applied).toEqual(sequence.slice(0, when === "before" ? sequence.indexOf(step) : cleanup ? 6 : 5));
        expect(restored.outbox.inFlight()).toHaveLength(0);
        expect(new Set(applied).size).toBe(applied.length);
      } finally {
        restored.close();
      }
    }
  },
  30000,
);
test("INV-FINAL-001 changed binding stops the next effect and releases the lease", async () => {
  const { store } = fakeStore();
  const applied: Step[] = [];
  const port: FinalPort = {
    check: async (s) => s.step !== "archive",
    run: async (s) => {
      applied.push(s.step);
      return { status: "ok" };
    },
    probe: async () => undefined,
  };
  registerSteps(store.registry, port.probe);
  try {
    expect((await finalizeSequence(store, job, port)).status).toBe("changed");
    expect(applied).toEqual(["work"]);
    expect((await finalizeSequence(store, job, port)).status).toBe("changed");
    expect(applied).toEqual(["work"]);
  } finally {
    store.close();
  }
});

test("retry after a transient check resumes past confirmed steps", async () => {
  const { store } = fakeStore();
  const applied: Step[] = [];
  let fail = true;
  const port: FinalPort = {
    check: async (stage) => {
      if (stage.step === "push" && fail) throw Error("temporary");
      return true;
    },
    run: async (stage) => {
      applied.push(stage.step);
      return { status: "ok" };
    },
    probe: async () => undefined,
  };
  registerSteps(store.registry, port.probe);
  try {
    expect(await finalizeSequence(store, job, port).catch((error: unknown) => error)).toEqual(Error("temporary"));
    expect(applied).toEqual(["work", "archive", "target"]);
    fail = false;
    expect((await finalizeSequence(store, job, port)).status).toBe("ok");
    expect(applied).toEqual(["work", "archive", "target", "push", "pr"]);
  } finally {
    store.close();
  }
});
test.each(["archive", "push"] as const)(
  "driver recovers after %s without repeating an external operation",
  async (step) => {
    const r = await restartFinal(step);
    try {
      await r.resume();
      expect(r.read()?.a.state).toBe("awaiting_merge");
      expect(await r.git.parent(await r.git.head())).toBe(r.msg.candidate.headSha);
      expect(await r.git.remoteTip()).toBe(await r.git.head());
      expect(readFileSync(r.reflog, "utf8").trim().split("\n")).toHaveLength(1);
      expect(r.runs).toEqual(["work", "archive", "target", "push", "pr"]);
      expect(r.fake.calls.filter((args) => args[1] === "create")).toHaveLength(1);
    } finally {
      r.restored.close();
    }
  },
  30000,
);
