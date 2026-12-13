import { createHash } from "node:crypto";

/** Bytes are compared without whitespace/header rewriting: no canonicalization is certified yet. */
export type GeneratedFiles = ReadonlyMap<string, Uint8Array>;
export type SchemaDifference = Readonly<{ path: string; kind: "added" | "deleted" | "changed" }>;

export interface GeneratorManifest {
  readonly version: string;
  readonly arguments: readonly string[];
  readonly binarySha256: string;
  readonly generatedSha256: string;
  readonly canonicalization: "none";
}

export const GENERATOR_ARGUMENTS = ["app-server", "generate-ts", "--experimental", "--out", "<output>"] as const;

export function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Length framing makes both paths and bytes part of an unambiguous complete-set fingerprint. */
export function fingerprint(files: GeneratedFiles): string {
  const hash = createHash("sha256");
  for (const [name, bytes] of [...files].toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    const path = new TextEncoder().encode(name);
    hash.update(`${path.byteLength}:`).update(path).update(`${bytes.byteLength}:`).update(bytes);
  }
  return hash.digest("hex");
}

export function compareGenerated(expected: GeneratedFiles, actual: GeneratedFiles): SchemaDifference[] {
  const paths = [...new Set([...expected.keys(), ...actual.keys()])].toSorted();
  return paths.flatMap((path): SchemaDifference[] => {
    const before = expected.get(path);
    const after = actual.get(path);
    if (before === undefined) return [{ path, kind: "added" }];
    if (after === undefined) return [{ path, kind: "deleted" }];
    return Buffer.from(before).equals(after) ? [] : [{ path, kind: "changed" }];
  });
}

/** Errors contain only fixed codes; never include generator stderr, paths or arbitrary metadata. */
export class SchemaCheckError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "SchemaCheckError";
  }
}

export function verifyVersion(pin: string, reported: string): void {
  if (pin !== "codex-cli 0.177.3" || reported.trim() !== pin) {
    throw new SchemaCheckError("schema_version_mismatch");
  }
}

export function readManifest(value: unknown, pin: string): GeneratorManifest {
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    !("arguments" in value) ||
    !("canonicalization" in value) ||
    !("binarySha256" in value) ||
    !("generatedSha256" in value)
  )
    throw new SchemaCheckError("schema_manifest_invalid");
  const record = value;
  if (
    record.version !== pin ||
    JSON.stringify(record.arguments) !== JSON.stringify(GENERATOR_ARGUMENTS) ||
    record.canonicalization !== "none" ||
    typeof record.binarySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.binarySha256) ||
    typeof record.generatedSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(record.generatedSha256)
  ) {
    throw new SchemaCheckError("schema_manifest_invalid");
  }
  return {
    version: pin,
    arguments: GENERATOR_ARGUMENTS,
    binarySha256: record.binarySha256,
    generatedSha256: record.generatedSha256,
    canonicalization: "none",
  };
}

export interface SchemaGenerator {
  version(): Promise<string>;
  binaryDigest(): Promise<string>;
  generate(): Promise<GeneratedFiles>;
}

/** A separate generator port keeps ordinary tests offline; the CLI supplies the real process port. */
export async function checkSchema(
  pin: string,
  manifest: GeneratorManifest,
  expected: GeneratedFiles,
  generator: SchemaGenerator,
): Promise<readonly SchemaDifference[]> {
  verifyVersion(pin, await generator.version());
  readManifest(manifest, pin);
  if ((await generator.binaryDigest()) !== manifest.binarySha256) {
    throw new SchemaCheckError("schema_generator_fingerprint_mismatch");
  }
  if (expected.size === 0 || fingerprint(expected) !== manifest.generatedSha256) {
    throw new SchemaCheckError("schema_capture_fingerprint_mismatch");
  }
  return compareGenerated(expected, await generator.generate());
}
