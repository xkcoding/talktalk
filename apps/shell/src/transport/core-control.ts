import { invoke } from "@tauri-apps/api/core";

export type CoreControlOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "unavailable"; readonly reason: string }
  | { readonly ok: false; readonly kind: "error" | "repair"; readonly reason: string };

export interface CoreControl {
  stop(): Promise<unknown>;
  update(): Promise<unknown>;
  uninstall(confirmed?: readonly string[]): Promise<unknown>;
  repair(): Promise<CoreControlOutcome>;
  kickstart(): Promise<CoreControlOutcome>;
}

export type TauriInvoker = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

const UNAVAILABLE_REASON = "当前版本尚未接入启动命令，请手动启动躬行服务。";
const START_ERROR_REASON = "启动躬行服务未成功，请检查后台服务配置后再试。";

function isUnknownCommandError(err: unknown): boolean {
  if (typeof err === "string") {
    return /unknown_command|command\s+core_kickstart\s+not\s+found|not\s+found/i.test(err);
  }
  if (typeof err === "object" && err !== null) {
    if (Reflect.get(err, "code") === "unknown_command") return true;
    const rawMsg: unknown = Reflect.get(err, "message");
    const msg = typeof rawMsg === "string" ? rawMsg : "";
    return /unknown_command|command\s+core_kickstart\s+not\s+found|not\s+found/i.test(msg);
  }
  return false;
}

export function createTauriCoreControl(invoker: TauriInvoker = invoke): CoreControl {
  return {
    stop: () => invoker("stop"),
    update: () => invoker("update", { staged: true }),
    uninstall: (confirmed) => invoker("uninstall", { confirmed: confirmed ?? null }),
    async repair(): Promise<CoreControlOutcome> {
      try {
        await invoker("install_or_repair");
      } catch {
        return { ok: false, kind: "repair", reason: "后台服务修复未完成，请重试。" };
      }
      return this.kickstart();
    },
    async kickstart(): Promise<CoreControlOutcome> {
      try {
        await invoker("core_kickstart");
        return { ok: true };
      } catch (error: unknown) {
        if (error && typeof error === "object" && Reflect.get(error, "code") === "repair_required") {
          return { ok: false, kind: "repair", reason: "请确认使用当前应用修复并启动后台服务。" };
        }
        if (isUnknownCommandError(error)) {
          return { ok: false, kind: "unavailable", reason: UNAVAILABLE_REASON };
        }
        return { ok: false, kind: "error", reason: START_ERROR_REASON };
      }
    },
  };
}

interface StartActionState {
  readonly busy: boolean;
  readonly inactive: boolean;
  readonly inactiveReason: string | null;
  readonly error: string | null;
}

export interface StartActionController {
  getState(): StartActionState;
  trigger(repair?: boolean): Promise<CoreControlOutcome | null>;
  subscribe(listener: () => void): () => void;
}

export function createStartActionController(control: CoreControl): StartActionController {
  let state: StartActionState = {
    busy: false,
    inactive: false,
    inactiveReason: null,
    error: null,
  };
  let inflight: Promise<CoreControlOutcome> | null = null;
  const listeners = new Set<() => void>();

  const setState = (next: StartActionState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  return {
    getState() {
      return state;
    },
    async trigger(repair = false) {
      if (state.inactive) return null;
      if (inflight !== null) return inflight;
      setState({ busy: true, inactive: false, inactiveReason: null, error: null });
      const run = repair ? control.repair() : control.kickstart();
      inflight = run;
      const outcome = await run;
      inflight = null;
      if (outcome.ok) {
        setState({ busy: false, inactive: false, inactiveReason: null, error: null });
      } else if (outcome.kind === "unavailable") {
        setState({
          busy: false,
          inactive: true,
          inactiveReason: outcome.reason,
          error: null,
        });
      } else {
        setState({
          busy: false,
          inactive: false,
          inactiveReason: null,
          error: outcome.reason,
        });
      }
      return outcome;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
