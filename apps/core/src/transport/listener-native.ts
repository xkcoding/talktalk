import { dlopen, FFIType, ptr } from "bun:ffi";
import net from "node:net";

/** Bind synchronously under the caller's restrictive umask, then let Bun drive descriptor I/O. */
export function nativeListener(file: string, connection: (socket: net.Socket) => void, failed: () => void) {
  if (process.platform !== "darwin") throw new Error("unsupported_listener");
  const { i32, u32, pointer } = FFIType;
  const lib = dlopen("/usr/lib/libSystem.B.dylib", {
    socket: { args: [i32, i32, i32], returns: i32 },
    bind: { args: [i32, pointer, u32], returns: i32 },
    listen: { args: [i32, i32], returns: i32 },
    fcntl: { args: [i32, i32, i32], returns: i32 },
    close: { args: [i32], returns: i32 },
  });
  const fd = lib.symbols.socket(1, 1, 0);
  if (fd < 0) {
    lib.close();
    throw new Error("bind_failed");
  }
  try {
    const encoded = Buffer.from(file);
    if (encoded.length >= 104 || file.includes("\0")) throw new Error("unsafe_path");
    const address = Buffer.alloc(106);
    address[0] = 106;
    address[1] = 1;
    encoded.copy(address, 2);
    if (
      lib.symbols.fcntl(fd, 2, 1) !== 0 ||
      lib.symbols.bind(fd, ptr(address), 106) !== 0 ||
      lib.symbols.listen(fd, 128) !== 0
    )
      throw new Error("bind_failed");
    const server = net.createServer(connection);
    server.on("error", failed);
    // The fd is already AF_UNIX. Bun's Node adapter also forwards a hostname;
    // keep that unused metadata loopback-only (there is no port or TCP bind).
    server.listen({ fd, host: "127.0.0.1" });
    if (!server.listening) throw new Error("bind_failed");
    // The descriptor transfers to the event-loop server. It never knows the filesystem path,
    // so bindEndpoint alone controls inode-checked cleanup.
    lib.close();
    let closed = false;
    return {
      close: () => {
        if (closed) return;
        closed = true;
        server.close();
      },
    };
  } catch {
    lib.symbols.close(fd);
    lib.close();
    throw new Error("bind_failed");
  }
}
