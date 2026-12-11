import {
  failure,
  success,
  type CredentialRef,
  type Failure,
  type KeychainBackend,
  type Result,
} from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

/** Memory-only test double. Stored values and failure controls never go to a filesystem. */
export class MemoryKeychain implements KeychainBackend {
  #items = new Map<string, SecretValue>();
  #next: { reason: Failure; apply: boolean } | undefined;
  readonly calls: { operation: string; ref: CredentialRef }[] = [];

  failNext(reason: Failure, apply = false): void {
    if (apply && reason !== "uncertain") throw new Error("only_uncertain_can_apply");
    this.#next = { reason, apply };
  }

  #run<T>(operation: string, ref: CredentialRef, action: () => Result<T>): Result<T> {
    this.calls.push({ operation, ref: { ...ref } });
    const fault = this.#next;
    this.#next = undefined;
    if (fault && !fault.apply) return failure(fault.reason);
    const result = action();
    if (fault) {
      if (result.ok && result.value instanceof SecretValue) result.value.dispose();
      return failure(fault.reason);
    }
    return result;
  }

  create(ref: CredentialRef, value: SecretValue): Result<void> {
    return this.#run("create", ref, () => {
      if (this.#items.has(ref.account)) return failure("conflict");
      this.#items.set(
        ref.account,
        value.use((bytes) => new SecretValue(bytes)),
      );
      return success(undefined);
    });
  }
  replace(ref: CredentialRef, value: SecretValue): Result<void> {
    return this.#run("replace", ref, () => {
      const prior = this.#items.get(ref.account);
      if (!prior) return failure("not_set");
      const replacement = value.use((bytes) => new SecretValue(bytes));
      prior.dispose();
      this.#items.set(ref.account, replacement);
      return success(undefined);
    });
  }
  read(ref: CredentialRef): Result<SecretValue> {
    return this.#run("read", ref, () => {
      const item = this.#items.get(ref.account);
      return item ? success(item.use((bytes) => new SecretValue(bytes))) : failure("not_set");
    });
  }
  remove(ref: CredentialRef): Result<void> {
    return this.#run("remove", ref, () => {
      const item = this.#items.get(ref.account);
      if (!item) return failure("not_set");
      item.dispose();
      this.#items.delete(ref.account);
      return success(undefined);
    });
  }
  exists(ref: CredentialRef): Result<boolean> {
    return this.#run("exists", ref, () => success(this.#items.has(ref.account)));
  }
  dispose(): void {
    for (const item of this.#items.values()) item.dispose();
    this.#items.clear();
  }
}
