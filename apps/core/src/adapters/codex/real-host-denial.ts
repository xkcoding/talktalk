import { decodeEnvelope } from "./envelope.ts";
/** Missing durable request state permits only the protocol's empty/decline responses. */
export function protocolDenial(line: string): boolean {
  const frame = decodeEnvelope(line);
  if (frame?.kind === "error") return frame.code === -32601;
  if (frame?.kind !== "response") return false;
  const result = JSON.stringify(frame.result);
  return [
    '{"decision":"decline"}',
    '{"action":"decline","content":null,"_meta":null}',
    '{"permissions":{},"scope":"turn"}',
    '{"answers":{}}',
  ].includes(result);
}
