export interface Peer {
  readonly uid: number;
  readonly pid: number;
  readonly sandbox: "clear" | "sandboxed" | "unknown";
}

/** Kernel calls are injected; caller claims never populate this structure. */
export interface PeerAPI {
  uid(fd: number): number | undefined;
  pid(fd: number): number | undefined;
  sandbox(pid: number): number;
}

// Repeated numeric identity checks do not eliminate PID reuse; see the C5 design residual risk.
export function inspectPeer(api: PeerAPI, fd: number): Peer | undefined {
  try {
    const uid = api.uid(fd);
    const pid = api.pid(fd);
    if (
      uid === undefined ||
      pid === undefined ||
      !Number.isSafeInteger(uid) ||
      uid < 0 ||
      !Number.isSafeInteger(pid) ||
      pid <= 0
    )
      return undefined;
    const classification = api.sandbox(pid);
    if (api.pid(fd) !== pid || api.uid(fd) !== uid) return undefined;
    return { uid, pid, sandbox: classification === 0 ? "clear" : classification > 0 ? "sandboxed" : "unknown" };
  } catch {
    return undefined;
  }
}
