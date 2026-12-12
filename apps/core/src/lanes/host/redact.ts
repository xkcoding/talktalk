// Redaction in the lane host before the journal (design D7, INV-LANE-004, INV-CRED-001): the
// credentials redactor (secret patterns + exact injected values) runs over the string values of
// each parsed agent line; a line that is not JSON, or whose routing fields would change, is
// redacted as raw text; a line too large to scan is replaced whole. Injected values stay in this
// process's memory only.
import { REDACTED, Redactor } from "../../secrets/redaction.ts";
import { SecretValue } from "../../secrets/secret-value.ts";

/** A one-line redactor holding `secrets` (by environment name) as exact values. */
export function lineRedactor(secrets: Readonly<Record<string, string>>): (line: string) => string {
  const redactor = new Redactor();
  for (const value of Object.values(secrets)) {
    if (value.length === 0) continue;
    const secret = SecretValue.fromText(value);
    redactor.register(secret);
    secret.dispose();
  }
  return (line) => redactLine(redactor, line);
}

function redactLine(redactor: Redactor, line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return rawText(redactor, line);
  }
  const result = redactor.data(parsed);
  return result.ok ? JSON.stringify(result.value) : rawText(redactor, line);
}

function rawText(redactor: Redactor, line: string): string {
  try {
    return redactor.text(line);
  } catch {
    return JSON.stringify({ redacted: REDACTED, reason: "redaction_limit" });
  }
}
