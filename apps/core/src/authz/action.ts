// The normalized action every agent request becomes (overview §2.7 step 1; design.md D3, D4) and the
// reasons the classifier attaches to it (spec "Risk classification and tiers").
import { ACTION_KINDS, s, type RiskId } from "@talktalk/protocol";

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
  /** HTTP method when the request names one or its curl command implies one (normalize/method.ts); absent = unknown. */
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
  /**
   * A vetted read-only invocation (rules/readonly.ts): parsed by its program's grammar, no directory
   * operand for a program that descends, no git helper configured. Absent means no (fail closed).
   */
  readonly readOnly?: boolean;
}

const ActionSchema = s.object({
  kind: s.enum(ACTION_KINDS),
  argv: s.array(s.string({ max: 65_536 }), { max: 1024 }),
  cwd: s.string({ min: 1, max: 4096 }),
  paths: s.array(s.string({ min: 1, max: 4096 }), { max: 1024 }),
  network: s.optional(
    s.object({
      host: s.string({ min: 1, max: 255 }),
      port: s.int({ min: 1, max: 65_535 }),
      protocol: s.string({ min: 1, max: 32 }),
      method: s.optional(s.string({ min: 1, max: 16 })),
    }),
  ),
  interpreter: s.boolean(),
  contentDigest: s.nullable(s.string({ min: 1, max: 128 })),
  readOnly: s.optional(s.boolean()),
});

/** A value that is a well-formed action; an unknown kind or a missing field is `undefined`. */
export function decodeAction(value: unknown): Action | undefined {
  const decoded = ActionSchema.decode(value);
  return decoded.ok ? decoded.value : undefined;
}
