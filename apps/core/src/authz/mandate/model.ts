// The mandate (overview §2.7; spec "Mandate content bounds", "Inferred intent needs owner
// confirmation"; INV-AUTHZ-011): the explicit scope every automatic decision is judged against.
// Pure: `instantiateMandate` runs inside the caller's dispatch transaction (C11).
import { ACTION_KINDS, fields, s, type Infer, type MandateId, type TaskId, type Timestamp } from "@talktalk/protocol";

import type { Capabilities } from "../../adapters/contract.ts";
import { FileChangeSchema } from "../action.ts";
import type { Template } from "../templates/model.ts";
import { coverageGapsOf } from "./coverage.ts";

/** Fix rounds a mandate may ever allow (overview §2.7 budget; INV-DISPATCH-006). */
export const MAX_FIX_ROUNDS = 2;

const argv = s.array(s.string({ max: 4096 }), { min: 1, max: 256 });
const host = s.string({ min: 1, max: 255 });
const paths = s.array(fields.absPath, { max: 256 });

export const GrantMatcherSchema = s.union("type", [
  s.object({ type: s.literal("exec"), argv, cwd: fields.absPath, digest: s.nullable(fields.digest) }),
  s.object({
    type: s.literal("network"),
    host,
    port: s.int({ min: 1, max: 65_535 }),
    protocol: s.string({ min: 1, max: 32 }),
    /** The granted request's method. Every grant created records one (round 3 F7); without it a grant matches nothing. */
    method: s.optional(s.string({ min: 1, max: 16 })),
  }),
  s.object({
    type: s.literal("path"),
    kind: s.enum(["write", "create", "delete", "move"]),
    paths: s.array(fields.absPath, { min: 1, max: 256 }),
    /** The exact ordered (kind, source, destination) changes (round 2 N8). */
    changes: s.array(FileChangeSchema, { min: 1, max: 256 }),
  }),
]);
export type GrantMatcher = Infer<typeof GrantMatcherSchema>;

export const GrantSchema = s.object({
  id: s.id("grant"),
  matcher: GrantMatcherSchema,
  approvalId: s.id("approval"),
  createdBy: s.literal("owner"),
  at: s.timestamp(),
});
export type Grant = Infer<typeof GrantSchema>;

const ScopeSchema = s.object({
  worktree: fields.absPath,
  readPaths: paths,
  writePaths: paths,
  exec: s.object({ allow: s.array(argv, { max: 256 }), deny: s.array(argv, { max: 256 }) }),
  prefixAllowlist: s.array(argv, { max: 256 }),
  network: s.object({
    hosts: s.array(host, { max: 256 }),
    methods: s.array(s.string({ min: 1, max: 16 }), { max: 16 }),
  }),
  tools: s.array(s.string({ min: 1, max: 128 }), { max: 256 }),
  secrets: s.array(
    s.object({ credentialId: s.id("cred"), envName: s.string({ min: 1, max: 128, pattern: /^[A-Z_][A-Z0-9_]*$/ }) }),
    { max: 64 },
  ),
  externalEffects: s.array(s.string({ max: 64 }), { max: 64 }),
});

const MandateShape = s.object({
  id: s.id("mandate"),
  version: s.int({ min: 1 }),
  subject: s.object({ kind: s.literal("task"), id: s.id("task") }),
  grantedBy: s.object({
    kind: s.enum(["owner_message", "owner_action", "job_definition"]),
    ref: s.string({ min: 1, max: 256 }),
  }),
  intent: s.enum(["explicit", "inferred"]),
  template: s.object({ id: s.id("template"), version: s.int({ min: 1 }) }),
  scope: ScopeSchema,
  budget: s.object({
    maxTurns: s.int({ min: 1 }),
    maxFixRounds: s.int({ min: 0 }),
    wallClockMs: s.int({ min: 1 }),
  }),
  expiresAt: s.nullable(s.timestamp()),
  grants: s.array(GrantSchema, { max: 4096 }),
  coverageGaps: s.array(s.enum(ACTION_KINDS), { max: ACTION_KINDS.length }),
});
export type Mandate = Infer<typeof MandateShape>;
export type MandateScope = Mandate["scope"];
export type MandateSubject = Mandate["subject"];
export type GrantedBy = Mandate["grantedBy"];
export type Intent = Mandate["intent"];

export type BoundsField = "budget.maxFixRounds" | "scope.externalEffects";
export interface BoundsError {
  readonly code: "mandate_bounds";
  readonly field: BoundsField;
  readonly message: string;
}

/** The first bound a mandate (or template budget/scope) breaks, naming the field. */
export function boundsProblem(value: {
  readonly budget: { readonly maxFixRounds: number };
  readonly scope: { readonly externalEffects: readonly string[] };
}): BoundsError | undefined {
  if (value.budget.maxFixRounds > MAX_FIX_ROUNDS) {
    return {
      code: "mandate_bounds",
      field: "budget.maxFixRounds",
      message: `maxFixRounds is ${value.budget.maxFixRounds}; at most ${MAX_FIX_ROUNDS} fix rounds are allowed`,
    };
  }
  if (value.scope.externalEffects.length > 0) {
    return {
      code: "mandate_bounds",
      field: "scope.externalEffects",
      message: `external effects must be empty (S5: push, merge and send always need the owner); got ${value.scope.externalEffects.join(", ")}`,
    };
  }
  return undefined;
}

/** Decodes a stored mandate; anything malformed or out of bounds is `undefined` (fail closed). */
export const MandateSchema = s.refine(MandateShape, (mandate) => boundsProblem(mandate)?.message);

export function decodeMandate(value: unknown): Mandate | undefined {
  const decoded = MandateSchema.decode(value);
  return decoded.ok ? decoded.value : undefined;
}

export interface InstantiateInput {
  readonly mandateId: MandateId;
  readonly template: Template;
  readonly subject: { readonly kind: "task"; readonly id: TaskId };
  readonly grantedBy: GrantedBy;
  readonly intent: Intent;
  /** The adapter's capability flags; action classes it cannot gate become coverage gaps. */
  readonly capabilities: Capabilities;
  /** Canonical worktree path of the task (known at dispatch: C11 D5 naming). */
  readonly worktree: string;
  readonly expiresAt: Timestamp | null;
}

export type InstantiateResult =
  | { readonly ok: true; readonly mandate: Mandate }
  | { readonly ok: false; readonly error: BoundsError };

const union = (base: readonly string[], extra: readonly string[]): string[] => [...new Set([...base, ...extra])];

/**
 * Version 1 of the subject's mandate, copied from the template at its version (later template edits
 * do not change running tasks). The worktree is always readable and writable; template paths add to it.
 */
export function instantiateMandate(input: InstantiateInput): InstantiateResult {
  const { template } = input;
  const problem = boundsProblem(template);
  if (problem !== undefined) return { ok: false, error: problem };
  const tree = `${input.worktree}/**`;
  const mandate: Mandate = {
    id: input.mandateId,
    version: 1,
    subject: input.subject,
    grantedBy: input.grantedBy,
    intent: input.intent,
    template: { id: template.id, version: template.version },
    scope: {
      worktree: input.worktree,
      readPaths: union([tree], template.scope.readPaths),
      writePaths: union([tree], template.scope.writePaths),
      exec: { allow: template.scope.exec.allow, deny: template.scope.exec.deny },
      prefixAllowlist: template.scope.prefixAllowlist,
      network: { hosts: template.scope.network.hosts, methods: template.scope.network.methods },
      tools: template.scope.tools,
      secrets: template.scope.secrets,
      externalEffects: [],
    },
    budget: template.budget,
    expiresAt: input.expiresAt,
    grants: [],
    coverageGaps: coverageGapsOf(input.capabilities),
  };
  return { ok: true, mandate };
}

/** An `inferred` mandate authorizes nothing until the owner confirms it (spec "Inferred intent"). */
export const mandateAuthorizes = (mandate: Mandate): boolean => mandate.intent === "explicit";
