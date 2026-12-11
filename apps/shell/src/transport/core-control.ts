import { invoke } from "@tauri-apps/api/core";

export type CoreControlOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "unavailable"; readonly reason: string }
  | { readonly ok: false; readonly kind: "error"; readonly reason: string };

export interface CoreControl {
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
    async kickstart(): Promise<CoreControlOutcome> {
      try {
        await invoker("core_kickstart");
        return { ok: true };
      } catch (error: unknown) {
        if (isUnknownCommandError(error)) {
          return { ok: false, kind: "unavailable", reason: UNAVAILABLE_REASON };
        }
        return { ok: false, kind: "error", reason: START_ERROR_REASON };
      }
    },
  };
}

export interface StartActionState {
  readonly busy: boolean;
  readonly inactive: boolean;
  readonly inactiveReason: string | null;
  readonly error: string | null;
}

export interface StartActionController {
  getState(): StartActionState;
  trigger(): Promise<CoreControlOutcome | null>;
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
    async trigger() {
      if (state.inactive) return null;
      if (inflight !== null) return inflight;
      setState({ busy: true, inactive: false, inactiveReason: null, error: null });
      const run = control.kickstart();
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
