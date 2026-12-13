import { isPlainObject } from "@talktalk/protocol";

import type { AgentEvent } from "../contract.ts";
import { wireId, type Redact } from "./content-events.ts";
import type { ToolRequestUserInputQuestion } from "./generated/v2/ToolRequestUserInputQuestion.ts";
import { permissionProfile } from "./permission-profile.ts";
import type { ApprovalMethod, RequestEntry } from "./request-state.ts";

export const QUESTION_METHOD = "item/tool/requestUserInput";
export const PERMISSION_METHOD = "item/permissions/requestApproval";

export function structuredRequest(
  method: ApprovalMethod,
  params: Record<string, unknown>,
  redact: Redact,
): Pick<RequestEntry, "permissions" | "questions"> {
  if (method === PERMISSION_METHOD) return { permissions: permissionProfile(params["permissions"], redact) };
  if (method === "item/commandExecution/requestApproval" && params["additionalPermissions"] != null)
    return { permissions: permissionProfile(params["additionalPermissions"], redact) };
  if (method !== QUESTION_METHOD) return {};
  const questions = params["questions"];
  if (!Array.isArray(questions) || questions.length === 0 || questions.length > 64)
    throw new Error("questions_invalid");
  const ids = new Set<string>();
  const clean = (value: unknown): string => {
    if (typeof value !== "string" || value.length > 65536) throw new Error("question_text_invalid");
    return redact(value);
  };
  const result: ToolRequestUserInputQuestion[] = [];
  for (const question of questions) {
    if (
      !isPlainObject(question) ||
      !wireId(question["id"]) ||
      ids.has(question["id"]) ||
      redact(question["id"]) !== question["id"] ||
      typeof question["isOther"] !== "boolean" ||
      typeof question["isSecret"] !== "boolean"
    )
      throw new Error("question_identity_invalid");
    ids.add(question["id"]);
    const options = question["options"];
    if (options !== null && (!Array.isArray(options) || options.length > 64))
      throw new Error("question_options_invalid");
    result.push({
      id: question["id"],
      header: clean(question["header"]),
      question: clean(question["question"]),
      isOther: question["isOther"],
      isSecret: question["isSecret"],
      options:
        options === null
          ? null
          : options.map((option) => {
              if (!isPlainObject(option)) throw new Error("question_option_invalid");
              return { label: clean(option["label"]), description: clean(option["description"]) };
            }),
    });
  }
  return { questions: result };
}
export function questionEvent(
  entry: RequestEntry,
): Pick<
  Extract<AgentEvent, { type: "question.asked" }>,
  "type" | "requestKey" | "request" | "questions" | "itemId" | "turnId"
> {
  return {
    type: "question.asked",
    requestKey: entry.requestKey,
    request: entry.request,
    questions: (entry.questions ?? []).map((question) => ({
      id: question.id,
      text: question.question,
      options: question.options?.map((option) => option.label) ?? [],
    })),
    ...(entry.itemId === undefined ? {} : { itemId: entry.itemId }),
    turnId: entry.turnId,
  };
}
