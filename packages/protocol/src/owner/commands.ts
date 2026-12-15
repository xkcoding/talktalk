// The Slice 1 owner command catalogue (design.md D13, spec "Slice 1 owner command catalogue"):
// 25 names, each with an argument schema and a success-value schema.
import { DETAIL_REASONS, errorFrom, type DetailReason, type ProtocolError } from "../errors.ts";
import { absPath, answerValue, changeId, generation, note, sha, shortText } from "../fields.ts";
import { DECISIONS } from "../risks.ts";
import { isPlainObject, s, type Infer, type Schema } from "../schema.ts";
import { CREDENTIAL_KINDS, ProxySettings, RepoCheck, TASK_KINDS, TemplateBudget, TemplateScope } from "./rows.ts";

const empty = s.object({});
const taskOnly = s.object({ taskId: s.id("task") });
const def = <A, V>(args: Schema<A>, value: Schema<V>) => ({ args, value });

/** `kind: review | propose` is reserved for later slices; `changeId` iff change, `prompt` iff free. */
const DispatchArgs = s.refine(
  s.object({
    repoId: s.id("repo"),
    kind: s.enum(TASK_KINDS),
    changeId: s.optional(changeId),
    prompt: s.optional(s.string({ min: 1, max: 20_000 })),
    instanceId: s.id("agent"),
    templateId: s.optional(s.id("template")),
  }),
  (args) => {
    if (args.kind === "review" || args.kind === "propose") {
      return { reason: `kind ${args.kind} is not available in Slice 1`, slug: "kind_not_available" };
    }
    if ((args.kind === "change") !== (args.changeId !== undefined)) return "changeId is required iff kind is change";
    return (args.kind === "free") === (args.prompt !== undefined) ? undefined : "prompt is required iff kind is free";
  },
);

export const COMMANDS = {
  "task.dispatch": def(DispatchArgs, s.object({ taskId: s.id("task"), attemptId: s.id("attempt") })),
  "task.cancel": def(taskOnly, empty),
  "task.retry": def(taskOnly, s.object({ attemptId: s.id("attempt"), generation })),
  "task.sendBack": def(s.object({ taskId: s.id("task"), note }), empty),
  "task.accept": def(
    s.object({
      taskId: s.id("task"),
      candidateSha: sha,
      confirmedItemIds: s.array(s.string({ min: 1, max: 64 }), { max: 256 }),
    }),
    empty,
  ),
  "task.discard": def(taskOnly, empty),
  "task.resolveUnknown": def(
    s.object({
      taskId: s.id("task"),
      resolution: s.enum(["review", "done", "failed", "redispatch"]),
      note: s.optional(note),
    }),
    s.object({ attemptId: s.optional(s.id("attempt")) }),
  ),
  "task.openLane": def(taskOnly, empty),
  "task.openPr": def(taskOnly, empty),
  "task.refreshMerge": def(taskOnly, empty),
  "attention.answer": def(
    s.object({
      attentionId: s.id("attention"),
      answer: s.oneOf([s.object({ decision: s.enum(DECISIONS), note: s.optional(note) }), answerValue]),
    }),
    empty,
  ),
  "approval.resend": def(s.object({ approvalId: s.id("approval") }), empty),
  "question.resend": def(s.object({ questionId: s.id("question") }), empty),
  "agent.configure": def(
    s.object({
      instanceId: s.optional(s.id("agent")),
      driver: s.literal("codex"),
      binaryPath: absPath,
      model: s.optional(s.string({ min: 1, max: 128 })),
    }),
    s.object({ instanceId: s.id("agent") }),
  ),
  "agent.recheck": def(s.object({ instanceId: s.id("agent") }), empty),
  "agent.optIn": def(s.object({ instanceId: s.id("agent"), cliVersion: s.string({ min: 1, max: 64 }) }), empty),
  /** The single message allowed to carry a secret value (client -> core); the result is a ref only. */
  "credential.set": def(
    s.object({
      credentialId: s.optional(s.id("cred")),
      service: shortText,
      account: shortText,
      kind: s.enum(CREDENTIAL_KINDS),
      value: s.secret({ max: 65_536 }),
    }),
    s.object({ credentialId: s.id("cred") }),
  ),
  "credential.check": def(s.object({ credentialId: s.id("cred") }), empty),
  "credential.remove": def(s.object({ credentialId: s.id("cred") }), empty),
  "settings.update": def(
    s.object({
      /** `notificationPermission` is read-only (set by the core from the notifier helper). */
      patch: s.object(
        {
          path: s.optional(s.array(s.string({ max: 1024 }), { max: 64 })),
          proxy: s.optional(ProxySettings),
          worktreeRoot: s.optional(absPath),
          laneRuntime: s.optional(absPath),
          terminalApp: s.optional(shortText),
        },
        { forbid: ["notificationPermission"] },
      ),
    }),
    empty,
  ),
  "repo.add": def(s.object({ path: absPath }), s.object({ repoId: s.id("repo") })),
  "repo.remove": def(s.object({ repoId: s.id("repo") }), empty),
  "repo.confirmChecks": def(s.object({ repoId: s.id("repo"), checks: s.array(RepoCheck, { max: 64 }) }), empty),
  "template.save": def(
    s.object({
      credentialConfirmation: s.optional(
        s.object({ tier: s.literal(3), credentialIds: s.array(s.id("cred"), { max: 64 }) }),
      ),
      template: s.object({
        templateId: s.optional(s.id("template")),
        repoId: s.id("repo"),
        taskKind: s.enum(["change", "free"]),
        scope: TemplateScope,
        budget: TemplateBudget,
      }),
    }),
    s.object({ templateId: s.id("template"), version: s.int({ min: 1 }) }),
  ),
  "template.remove": def(s.object({ templateId: s.id("template") }), empty),
} as const;

export type CommandName = keyof typeof COMMANDS;
export type CommandArgs<N extends CommandName> = Infer<(typeof COMMANDS)[N]["args"]>;
export type CommandValue<N extends CommandName> = Infer<(typeof COMMANDS)[N]["value"]>;
export type DecodedCommand = { [N in CommandName]: { readonly name: N; readonly args: CommandArgs<N> } }[CommandName];

export const COMMAND_NAMES: readonly CommandName[] = Object.keys(COMMANDS).filter(isCommandName);

export function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(COMMANDS, name);
}

const isArgsReason = (slug: string): slug is DetailReason<"invalid_args"> =>
  DETAIL_REASONS.invalid_args.some((reason) => reason === slug);

function decodeArgs(
  name: CommandName,
  args: unknown,
): { readonly ok: true; readonly command: DecodedCommand } | { readonly ok: false; readonly error: ProtocolError } {
  const result = COMMANDS[name].args.decode(args);
  if (result.ok) {
    const command = { name, args: result.value };
    return isDecodedCommand(command)
      ? { ok: true, command }
      : { ok: false, error: errorFrom("internal", "unreachable") };
  }
  const field = result.path === "" ? "args" : result.path;
  const slug = result.slug;
  const details = slug !== undefined && isArgsReason(slug) ? { field, reason: slug } : { field };
  return { ok: false, error: errorFrom("invalid_args", `${name}: ${field} ${result.reason}`, { details }) };
}

/** The pair was built from `COMMANDS[name]`, so its args match the name by construction. */
function isDecodedCommand(command: { name: CommandName; args: unknown }): command is DecodedCommand {
  return isPlainObject(command.args);
}

/** Decode a command frame's `name` and `args`: `unknown_command` or `invalid_args` (naming the field). */
export function decodeCommand(
  name: string,
  args: unknown,
): { readonly ok: true; readonly command: DecodedCommand } | { readonly ok: false; readonly error: ProtocolError } {
  if (!isCommandName(name))
    return { ok: false, error: errorFrom("unknown_command", `unknown command ${JSON.stringify(name)}`) };
  return decodeArgs(name, args);
}
