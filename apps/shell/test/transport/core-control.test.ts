import { describe, expect, test } from "bun:test";

import {
  createStartActionController,
  createTauriCoreControl,
  type CoreControlOutcome,
} from "../../src/transport/core-control.ts";

describe("CoreControl port and Tauri core_kickstart adapter", () => {
  test("resolves ok and calls core_kickstart once while busy", async () => {
    const calls: string[] = [];
    const deferred = Promise.withResolvers<unknown>();
    const control = createTauriCoreControl((cmd) => {
      calls.push(cmd);
      return deferred.promise;
    });
    const controller = createStartActionController(control);

    const first = controller.trigger();
    const second = controller.trigger();
    expect(controller.getState().busy).toBe(true);
    expect(calls).toEqual(["core_kickstart"]);

    deferred.resolve(null);
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ ok: true });
    expect(r2).toEqual({ ok: true });
    expect(controller.getState()).toEqual({
      busy: false,
      inactive: false,
      inactiveReason: null,
      error: null,
    });
  });

  test("marks 启动 inactive with reason on unknown_command and ignores further clicks", async () => {
    let calls = 0;
    const control = createTauriCoreControl((cmd) => {
      calls += 1;
      expect(cmd).toBe("core_kickstart");
      return Promise.reject({ code: "unknown_command", message: "Command core_kickstart not found" });
    });
    const controller = createStartActionController(control);

    const outcome = await controller.trigger();
    expect(outcome?.ok).toBe(false);
    if (outcome !== null && !outcome.ok) {
      expect(outcome.kind).toBe("unavailable");
      expect(outcome.reason.length).toBeGreaterThan(0);
    }

    const state = controller.getState();
    expect(state.busy).toBe(false);
    expect(state.inactive).toBe(true);
    expect(state.inactiveReason).toBeTruthy();

    // Subsequent trigger does not call the port again.
    const second = await controller.trigger();
    expect(second).toBeNull();
    expect(calls).toBe(1);
  });

  test("surfaces error while keeping 启动 actionable on runtime kickstart failure", async () => {
    const outcomes: CoreControlOutcome[] = [];
    const control = createTauriCoreControl(() => Promise.reject(new Error("launchctl exited with status 3")));
    const controller = createStartActionController(control);

    const outcome = await controller.trigger();
    if (outcome !== null) outcomes.push(outcome);
    expect(outcomes[0]?.ok).toBe(false);
    const state = controller.getState();
    expect(state.busy).toBe(false);
    expect(state.inactive).toBe(false);
    expect(state.error).toBeTruthy();
  });
});
