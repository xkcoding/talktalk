import { LazyNativeKeychain } from "./keychain-ffi.ts";
import { ScopedKeychain, type Authorize } from "./keychain-port.ts";
import { openSecurity } from "./native-api.ts";

/** Production composition, never constructed by the ordinary test suite. */
export function nativeKeychain(authorize: Authorize, keychainPath?: string) {
  const backend = new LazyNativeKeychain(() => openSecurity(keychainPath));
  return { port: new ScopedKeychain(backend, authorize), close: () => backend.close() };
}
