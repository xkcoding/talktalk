import { dlopen, FFIType, ptr } from "bun:ffi";

import type { PeerAPI } from "./peer.ts";

/** S4's macOS peer probe, with every syscall result checked and no executable-path logging. */
export function macPeerAPI(): PeerAPI & { close(): void } {
  if (process.platform !== "darwin") throw new Error("unsupported_peer_check");
  const { i32, pointer } = FFIType;
  const library = dlopen("/usr/lib/libSystem.B.dylib", {
    getpeereid: { args: [i32, pointer, pointer], returns: i32 },
    getsockopt: { args: [i32, i32, i32, pointer, pointer], returns: i32 },
    // Null operation only: no variadic arguments. Audit-token ABI needs a reviewed native shim.
    sandbox_check: { args: [i32, pointer, i32], returns: i32 },
  });
  return {
    uid(fd) {
      const uid = new Uint32Array(1);
      const gid = new Uint32Array(1);
      return library.symbols.getpeereid(fd, ptr(uid), ptr(gid)) === 0 ? uid[0] : undefined;
    },
    pid(fd) {
      const value = new Int32Array(1);
      const length = new Uint32Array([4]);
      const result = library.symbols.getsockopt(fd, 0, 2, ptr(value), ptr(length));
      return result === 0 && length[0] === 4 ? value[0] : undefined;
    },
    sandbox: (pid) => library.symbols.sandbox_check(pid, null, 0),
    close: () => library.close(),
  };
}
