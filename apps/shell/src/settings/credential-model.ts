// Credential rows, status keys and the commands the credentials page sends (split from
// CredentialsPage.tsx by responsibility).
import type { CommandArgs, CredentialRow, Infer } from "@talktalk/protocol";

import type { StatusKey } from "../status/index.ts";
import type { CommandClient, CommandOutcome } from "../transport/command-client.ts";

export type CredentialProjectionRow = Infer<typeof CredentialRow>;
export type CredentialStatusKey = Extract<StatusKey, `credential.${string}`>;

export const CREDENTIALS_EMPTY_POEM = "君子藏器于身，待时而动。";
export const CREDENTIALS_EMPTY_SOURCE = "《周易·系辞下》";

export function credentialStatusKey(state: CredentialProjectionRow["state"]): CredentialStatusKey {
  return `credential.${state}`;
}

/** A secret goes out once through the one-shot path: never queued, never resent (finding 1). */
export function submitCredentialSet(
  client: Pick<CommandClient, "issueOnce">,
  args: CommandArgs<"credential.set">,
): Promise<CommandOutcome> {
  // Not async: no frame of this helper (holding `args`) waits for the result.
  return client.issueOnce("credential.set", args);
}

export async function submitCredentialRemove(
  client: Pick<CommandClient, "issue">,
  args: CommandArgs<"credential.remove">,
): Promise<CommandOutcome> {
  return await client.issue("credential.remove", args);
}

export function readAndClearSecretInput(input: { value: string } | null): string {
  if (input === null) return "";
  const raw = input.value;
  input.value = "";
  return raw;
}
