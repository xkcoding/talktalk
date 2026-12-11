import { credentialRef } from "./keychain-port.ts";
// Opt-in subprocess entry. Loaded only by compiled native-smoke probes, never ordinary tests.
import { nativeKeychain } from "./native-keychain.ts";
import { SecretValue } from "./secret-value.ts";

const REF = credentialRef("cred_00000000000000000000000C30");
export async function nativeSmokeProbe(build: string): Promise<void> {
  let value: SecretValue | undefined;
  let native: ReturnType<typeof nativeKeychain> | undefined;
  try {
    const input: unknown = JSON.parse(await Bun.stdin.text());
    if (
      !input ||
      typeof input !== "object" ||
      !("keychain" in input) ||
      typeof input.keychain !== "string" ||
      !("action" in input) ||
      typeof input.action !== "string" ||
      !("value" in input) ||
      typeof input.value !== "string"
    )
      throw new Error("input_invalid");
    value = SecretValue.fromText(input.value);
    native = nativeKeychain((_operation, ref) => ref.credentialId === REF.credentialId, input.keychain);
    const action = input.action;
    if (action === "read") {
      const result = native.port.read(REF, { kind: "owner", confirmationId: "synthetic-smoke-confirmation" });
      if (!result.ok) console.log(JSON.stringify({ build, ok: false, reason: result.reason }));
      else {
        const expected = value;
        const equal = result.value.use((actual) => expected.use((wanted) => Buffer.from(actual).equals(wanted)));
        result.value.dispose();
        console.log(JSON.stringify({ build, ok: true, equal }));
      }
    } else {
      const result =
        action === "create"
          ? native.port.create(REF, value, { kind: "owner", confirmationId: "synthetic-smoke-confirmation" })
          : action === "replace"
            ? native.port.replace(REF, value, { kind: "owner", confirmationId: "synthetic-smoke-confirmation" })
            : action === "remove"
              ? native.port.remove(REF, { kind: "owner", confirmationId: "synthetic-smoke-confirmation" })
              : { ok: false, reason: "invalid_action" };
      console.log(JSON.stringify({ build, ...result }));
    }
  } catch {
    console.log(JSON.stringify({ build, ok: false, reason: "probe_failed" }));
    process.exitCode = 1;
  } finally {
    value?.dispose();
    native?.close();
  }
}
