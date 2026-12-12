import { createHash, timingSafeEqual } from "node:crypto";

import type { Random } from "../kernel/ports.ts";

export function newToken(random: Random): string {
  const bytes = random.bytes(32);
  if (bytes.length !== 32) throw new Error("token_source_failed");
  return Buffer.from(bytes).toString("hex");
}

/** Audience separation remains necessary even if a trusted caller accidentally reuses bytes. */
export function tokenVerifier(audience: "owner" | "helper", token: string): string {
  return createHash("sha256").update(`${audience}:${token}`).digest("hex");
}

export function matchesToken(audience: "owner" | "helper", token: unknown, verifier: string): boolean {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(verifier)) return false;
  return timingSafeEqual(Buffer.from(tokenVerifier(audience, token), "hex"), Buffer.from(verifier, "hex"));
}
