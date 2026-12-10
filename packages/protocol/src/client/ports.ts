// Ports of the client transport library (design.md D10). The library imports no platform module;
// the shell (Tauri IPC bridge), dev tools and e2e tests supply these.

/** Why a port closed or failed to open. `no_listener`: nothing listens on the socket (core not running). */
export type CloseReason = "closed" | "no_listener" | "error";

/**
 * One connection to the owner socket, reopenable. `send` takes one encoded frame (with its trailing
 * newline); `onFrame` delivers one frame line without the newline. `open()` resolves when connected;
 * a failed attempt reports its reason through `onClose` (the returned promise then rejects). A
 * `close()` called by the client is not reported back through `onClose`.
 */
export interface FramePort {
  open(): Promise<void>;
  send(frame: string): void;
  onFrame(callback: (frame: string) => void): void;
  onClose(callback: (reason: CloseReason) => void): void;
  close(): void;
}

export interface Clock {
  /** RFC 3339 UTC with milliseconds. */
  now(): string;
}

export type Cancel = () => void;

export interface Scheduler {
  after(ms: number, callback: () => void): Cancel;
}

/**
 * `bridged`: the WebView sends `hello{token: null}` and the shell's Rust host injects the owner token.
 * `token`: the client reads the owner token itself (dev tools, e2e).
 */
export type Auth = { readonly kind: "bridged" } | { readonly kind: "token"; readonly token: () => string };
