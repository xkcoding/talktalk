// The normalized action every agent request becomes (overview §2.7 step 1; design.md D3, D4) and the
// reasons the classifier attaches to it (spec "Risk classification and tiers").
import { ACTION_KINDS, type RiskId } from "@talktalk/protocol";

export type ActionKind = (typeof ACTION_KINDS)[number];

export function isActionKind(value: unknown): value is ActionKind {
  return typeof value === "string" && ACTION_KINDS.some((kind) => kind === value);
}

/** Risk reasons (with tiers, from the protocol) plus the `interpreter` flag, which has no tier. */
export type Reason = RiskId | "interpreter";

export interface NetworkDestination {
  readonly host: string;
  readonly port: number;
  readonly protocol: string;
  /** HTTP method when the request names one; absent for Codex network approvals. */
  readonly method?: string;
}

export interface Action {
  readonly kind: ActionKind;
  /** The command for `exec`; empty for every other kind. */
  readonly argv: readonly string[];
  /** Canonical (real) working directory. */
  readonly cwd: string;
  /** Canonical paths: file-change targets, or the operands of a command resolved against `cwd`. */
  readonly paths: readonly string[];
  readonly network?: NetworkDestination;
  /** Runs code chosen by its arguments (spec "No prefix approval for interpreters"). */
  readonly interpreter: boolean;
  /** `sha256:<hex>` over the code an interpreter action runs; null when not resolvable or not an interpreter. */
  readonly contentDigest: string | null;
}
