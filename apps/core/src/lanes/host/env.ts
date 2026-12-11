// The agent's spawn environment (design D5b, spec "Agent launched inside the sandbox with an
// explicit environment"): exactly the S4 lane environment plus mandate-injected credentials;
// nothing is inherited from the lane host. Every path is passed as a value, never through a shell.
import { TT_ENV } from "@talktalk/protocol";

export interface LaneEnvInput {
  /** The owner's home (codex needs it to find its own home; the profile confines the rest). */
  readonly home: string;
  readonly user: string;
  /** Developer directory (`xcode-select -p`): its `usr/bin` comes first so git is not the xcrun shim. */
  readonly developerDir: string;
  /** Directory holding the `tt` link, after the developer tools. */
  readonly ttShimDir?: string;
  readonly laneTmp: string;
  /** Lane git config (`gc.auto=0`, `maintenance.auto=false`). */
  readonly gitConfig: string;
  readonly proxyPort: number;
  /** This attempt's proxy credential (proxy/proxy.ts), carried in the proxy URL's user info. */
  readonly proxyCredential?: string;
  readonly ttSocket: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly generation: number;
  /** Injected credential values by environment name; memory only. */
  readonly secrets: Readonly<Record<string, string>>;
}

const SYSTEM_PATH = ["/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"] as const;

/** Lane git config content the core writes before the agent starts. */
export const LANE_GITCONFIG = "[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n";

export function laneEnv(input: LaneEnvInput): Record<string, string> {
  const user = input.proxyCredential === undefined ? "" : `lane:${encodeURIComponent(input.proxyCredential)}@`;
  const proxy = `http://${user}127.0.0.1:${input.proxyPort}`;
  const path = [
    `${input.developerDir}/usr/bin`,
    ...(input.ttShimDir === undefined ? [] : [input.ttShimDir]),
    ...SYSTEM_PATH,
  ];
  const base: Record<string, string> = {
    HOME: input.home,
    USER: input.user,
    PATH: path.join(":"),
    TMPDIR: input.laneTmp.endsWith("/") ? input.laneTmp : `${input.laneTmp}/`,
    GIT_CONFIG_GLOBAL: input.gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    NO_PROXY: "",
    TT_SOCKET: input.ttSocket,
    TT_TASK_ID: input.taskId,
    TT_ATTEMPT_ID: input.attemptId,
    TT_GENERATION: String(input.generation),
  };
  for (const name of TT_ENV) if (base[name] === undefined) throw new Error(`lane env misses ${name}`);
  for (const [name, value] of Object.entries(input.secrets)) {
    if (Object.hasOwn(base, name)) throw new Error(`injected credential may not replace ${name}`);
    base[name] = value;
  }
  return base;
}
