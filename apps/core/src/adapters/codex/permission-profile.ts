import { isPlainObject } from "@talktalk/protocol";

import type { Redact } from "./content-events.ts";
import type { AdditionalFileSystemPermissions } from "./generated/v2/AdditionalFileSystemPermissions.ts";
import type { FileSystemPath } from "./generated/v2/FileSystemPath.ts";
import type { FileSystemSandboxEntry } from "./generated/v2/FileSystemSandboxEntry.ts";
import type { GrantedPermissionProfile } from "./generated/v2/GrantedPermissionProfile.ts";
import type { RequestPermissionProfile } from "./generated/v2/RequestPermissionProfile.ts";

function text(value: unknown, redact: Redact): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192)
    throw new Error("permission_path_invalid");
  return redact(value);
}
function path(value: unknown, redact: Redact): FileSystemPath {
  if (!isPlainObject(value)) throw new Error("permission_path_invalid");
  if (value["type"] === "path") return { type: "path", path: text(value["path"], redact) };
  if (value["type"] === "glob_pattern") return { type: "glob_pattern", pattern: text(value["pattern"], redact) };
  const special = value["value"];
  if (value["type"] !== "special" || !isPlainObject(special)) throw new Error("permission_path_invalid");
  const kind = special["kind"];
  if (kind === "root" || kind === "minimal" || kind === "tmpdir" || kind === "slash_tmp")
    return { type: "special", value: { kind } };
  if (kind === "project_roots" || kind === "unknown") {
    const subpath = special["subpath"] === null ? null : text(special["subpath"], redact);
    return {
      type: "special",
      value: kind === "project_roots" ? { kind, subpath } : { kind, subpath, path: text(special["path"], redact) },
    };
  }
  throw new Error("permission_special_path_invalid");
}
function paths(value: unknown, redact: Redact): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > 1024) throw new Error("permission_paths_invalid");
  return value.map((item) => text(item, redact));
}
function fileSystem(value: unknown, redact: Redact): AdditionalFileSystemPermissions | null {
  if (value === null) return null;
  if (
    !isPlainObject(value) ||
    Object.keys(value).some((key) => !["read", "write", "entries", "globScanMaxDepth"].includes(key))
  )
    throw new Error("permission_filesystem_invalid");
  const entries: FileSystemSandboxEntry[] = [];
  if (value["entries"] !== undefined) {
    if (!Array.isArray(value["entries"]) || value["entries"].length > 1024)
      throw new Error("permission_entries_invalid");
    for (const entry of value["entries"]) {
      if (
        !isPlainObject(entry) ||
        (entry["access"] !== "read" && entry["access"] !== "write" && entry["access"] !== "deny")
      )
        throw new Error("permission_entry_invalid");
      entries.push({ path: path(entry["path"], redact), access: entry["access"] });
    }
  }
  const depth = value["globScanMaxDepth"];
  if (depth !== undefined && (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 0))
    throw new Error("permission_depth_invalid");
  return {
    read: paths(value["read"], redact),
    write: paths(value["write"], redact),
    ...(value["entries"] === undefined ? {} : { entries }),
    ...(typeof depth === "number" ? { globScanMaxDepth: depth } : {}),
  };
}
export function permissionProfile(value: unknown, redact: Redact): RequestPermissionProfile {
  if (!isPlainObject(value) || Object.keys(value).some((key) => key !== "network" && key !== "fileSystem"))
    throw new Error("permission_profile_invalid");
  const network = value["network"];
  if (
    network !== null &&
    (!isPlainObject(network) ||
      Object.keys(network).some((key) => key !== "enabled") ||
      (network["enabled"] !== null && typeof network["enabled"] !== "boolean"))
  )
    throw new Error("permission_network_invalid");
  const enabled = isPlainObject(network) ? network["enabled"] : null;
  if (enabled !== null && typeof enabled !== "boolean") throw new Error("permission_network_invalid");
  return { network: network === null ? null : { enabled }, fileSystem: fileSystem(value["fileSystem"], redact) };
}

/** Exact member subsets avoid inventing path, glob or platform-specific containment semantics. */
export function permissionSubset(requested: RequestPermissionProfile, approved: GrantedPermissionProfile): boolean {
  if (Object.keys(approved).some((key) => key !== "network" && key !== "fileSystem")) return false;
  if (approved.network?.enabled === true && requested.network?.enabled !== true) return false;
  const granted = approved.fileSystem,
    available = requested.fileSystem;
  if (granted === undefined) return true;
  if (available === null) return false;
  for (const key of ["read", "write"] as const) {
    if (granted[key]?.some((value) => !available[key]?.includes(value))) return false;
  }
  if (granted.globScanMaxDepth !== available.globScanMaxDepth) return false;
  const entries = granted.entries ?? [],
    originals = available.entries ?? [];
  for (const entry of entries) {
    if (entry.path.type === "special" && entry.path.value.kind === "unknown") return false;
    if (
      !originals.some(
        (original) =>
          JSON.stringify(original.path) === JSON.stringify(entry.path) &&
          (original.access === entry.access || (original.access === "write" && entry.access === "read")),
      )
    )
      return false;
  }
  return originals
    .filter((entry) => entry.access === "deny")
    .every((entry) => entries.some((grant) => JSON.stringify(grant) === JSON.stringify(entry)));
}
