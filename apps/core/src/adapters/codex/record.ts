import { decodeEnvelope } from "./envelope.ts";

interface RecordingScanner {
  readonly id: string;
  readonly revision: number;
  readonly credentialSafe: boolean;
  scan(text: string): readonly { readonly rule: string }[];
}
export interface RecordingInput {
  readonly scenario: string;
  readonly version: string;
  readonly fingerprint: string;
  readonly epoch: number;
  readonly records: readonly { readonly direction: "client-to-agent" | "agent-to-client"; readonly frame: unknown }[];
  readonly expected: readonly unknown[];
}
export interface RecordingPorts {
  readonly realAgents: boolean;
  readonly ownerAuthorized: boolean;
  readonly ci: boolean;
  readonly scanner: RecordingScanner | undefined;
  /** Atomically create both new files within the owned fixture directory; refuse existing paths/symlinks. */
  readonly writePair: (files: readonly { readonly name: string; readonly text: string }[]) => Promise<void>;
}

/** Record only an explicitly authorized capture. No volatile identity/decision rewrites or replay fallback. */
class RecordingError extends Error {}

export async function recordCapture(input: RecordingInput, ports: RecordingPorts): Promise<void> {
  try {
    await capture(input, ports);
  } catch (error) {
    throw error instanceof RecordingError ? error : new RecordingError("record_failed");
  }
}

async function capture(input: RecordingInput, ports: RecordingPorts): Promise<void> {
  if (!ports.realAgents || !ports.ownerAuthorized || ports.ci) throw new RecordingError("record_not_authorized");
  const scanner = ports.scanner;
  if (scanner === undefined || !scanner.credentialSafe) throw new RecordingError("record_scanner_required");
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.scenario) ||
    input.scenario.length > 100 ||
    input.version !== "0.173.0" ||
    !/^[a-f0-9]{64}$/.test(input.fingerprint) ||
    !Number.isSafeInteger(input.epoch) ||
    input.epoch < 1 ||
    input.records.length === 0 ||
    input.records.length > 100_000 ||
    input.expected.length > 100_000
  )
    throw new RecordingError("record_metadata_invalid");
  for (const record of input.records) {
    if (
      !["client-to-agent", "agent-to-client"].includes(record.direction) ||
      decodeEnvelope(JSON.stringify(record.frame)) === undefined
    )
      throw new RecordingError("record_frame_invalid");
  }
  const manifest = {
    formatVersion: 1,
    agent: "codex",
    cliVersion: input.version,
    protocolFingerprint: input.fingerprint,
    scenario: input.scenario,
    provenance: "recorded",
    redaction: { rule: scanner.id, revision: scanner.revision, credentialSafe: true },
  };
  const wire =
    [
      manifest,
      ...input.records.map((record, index) => ({
        ordinal: index + 1,
        direction: record.direction,
        connEpoch: input.epoch,
        frame: record.frame,
      })),
    ]
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n";
  const expected = input.expected.map((row) => JSON.stringify(row)).join("\n") + "\n";
  if (new TextEncoder().encode(wire + expected).length > 16 * 1024 * 1024)
    throw new RecordingError("record_capture_too_large");
  if (scanner.scan(wire).length > 0 || scanner.scan(expected).length > 0)
    throw new RecordingError("record_unsafe_capture");
  const base = `codex-${input.scenario}-${input.version}`;
  await ports.writePair([
    { name: `${base}.ndjson`, text: wire },
    { name: `${base}.expected.ndjson`, text: expected },
  ]);
}
