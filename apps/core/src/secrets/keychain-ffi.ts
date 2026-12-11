import { failure, success, type CredentialRef, type KeychainBackend, type Result } from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

export type NativeRef = number;
export type NativeOperation = "create" | "replace" | "read" | "remove" | "exists";
/** CoreFoundation ownership is explicit: every created object and copy result is owned. */
export interface NativeApi {
  constant(name: string): NativeRef;
  string(text: string): NativeRef;
  data(bytes: Uint8Array): NativeRef;
  dictionary(entries: readonly (readonly [NativeRef, NativeRef])[]): NativeRef;
  /** Optional explicit test keychain scope, using borrowed references owned by the API. */
  scope(operation: NativeOperation): readonly (readonly [NativeRef, NativeRef])[];
  add(query: NativeRef): number;
  update(query: NativeRef, attributes: NativeRef): number;
  copy(query: NativeRef): { status: number; ref: NativeRef };
  delete(query: NativeRef): number;
  bytes(data: NativeRef): Uint8Array;
  release(ref: NativeRef): void;
  close(): void;
}

export function nativeFailure(status: number, writing: boolean): Result<never> {
  if (status === -25300) return failure("not_set");
  if (status === -25299) return failure("conflict");
  if ([-25293, -25308, -128, -25291].includes(status)) return failure("keychain_denied");
  return failure(writing ? "uncertain" : "unavailable");
}

/** Loads only on an authorized operation through ScopedKeychain. No retries or delete/add replacement. */
export class LazyNativeKeychain implements KeychainBackend {
  #api: NativeApi | undefined;
  #load: () => NativeApi;
  #closed = false;

  constructor(load: () => NativeApi) {
    this.#load = load;
  }

  #perform(operation: NativeOperation, ref: CredentialRef, value?: SecretValue): Result<SecretValue | boolean | void> {
    if (this.#closed) return failure("unavailable");
    const writing = operation !== "read" && operation !== "exists";
    const owned: NativeRef[] = [];
    let api: NativeApi;
    try {
      api = this.#api ??= this.#load();
    } catch {
      return failure("unavailable"); // Nothing was submitted to Keychain.
    }
    const own = (pointer: NativeRef): NativeRef => {
      if (!pointer) throw new Error("native_allocation_failed");
      owned.push(pointer);
      return pointer;
    };
    const k = (name: string) => api.constant(name);
    let submitted = false;
    try {
      const entries: (readonly [NativeRef, NativeRef])[] = [
        [k("kSecClass"), k("kSecClassGenericPassword")],
        [k("kSecAttrService"), own(api.string(ref.service))],
        [k("kSecAttrAccount"), own(api.string(ref.account))],
        [k("kSecUseAuthenticationUI"), k("kSecUseAuthenticationUIFail")],
        ...api.scope(operation),
      ];
      if (operation === "read") {
        entries.push([k("kSecReturnData"), k("kCFBooleanTrue")], [k("kSecMatchLimit"), k("kSecMatchLimitOne")]);
      }
      if (operation === "exists") entries.push([k("kSecMatchLimit"), k("kSecMatchLimitOne")]);
      let attributes: NativeRef | undefined;
      if (value) {
        const data = value.use((bytes) => own(api.data(bytes)));
        if (operation === "create") entries.push([k("kSecValueData"), data]);
        else attributes = own(api.dictionary([[k("kSecValueData"), data]]));
      }
      const query = own(api.dictionary(entries));
      submitted = true;
      let status: number;
      switch (operation) {
        case "create":
          status = api.add(query);
          break;
        case "replace":
          if (!attributes) return failure("unavailable");
          status = api.update(query, attributes);
          break;
        case "remove":
          status = api.delete(query);
          break;
        case "exists":
        case "read": {
          const copied = api.copy(query);
          if (copied.ref) own(copied.ref); // Release even a failure's unexpected output.
          if (operation === "exists" && copied.status === -25300) return success(false);
          if (copied.status !== 0) return nativeFailure(copied.status, false);
          if (operation === "exists") return success(true);
          if (!copied.ref) return failure("unavailable");
          const bytes = api.bytes(copied.ref);
          try {
            return success(new SecretValue(bytes));
          } finally {
            bytes.fill(0);
          }
        }
      }
      return status === 0 ? success(undefined) : nativeFailure(status, writing);
    } catch {
      return failure(writing && submitted ? "uncertain" : "unavailable");
    } finally {
      for (const pointer of owned.toReversed()) api.release(pointer);
    }
  }
  create(ref: CredentialRef, value: SecretValue): Result<void> {
    return this.#write("create", ref, value);
  }
  replace(ref: CredentialRef, value: SecretValue): Result<void> {
    return this.#write("replace", ref, value);
  }
  remove(ref: CredentialRef): Result<void> {
    return this.#write("remove", ref);
  }
  #write(operation: "create" | "replace" | "remove", ref: CredentialRef, value?: SecretValue): Result<void> {
    const result = this.#perform(operation, ref, value);
    return result.ok ? success(undefined) : result;
  }
  read(ref: CredentialRef): Result<SecretValue> {
    const result = this.#perform("read", ref);
    if (!result.ok) return result;
    return result.value instanceof SecretValue ? success(result.value) : failure("unavailable");
  }
  exists(ref: CredentialRef): Result<boolean> {
    const result = this.#perform("exists", ref);
    return result.ok ? success(result.value === true) : result;
  }
  close(): void {
    this.#closed = true;
    this.#api?.close();
    this.#api = undefined;
  }
}
