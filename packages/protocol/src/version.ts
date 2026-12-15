// Protocol version (spec "Protocol version compatibility"): `{major, minor}`. Adding optional
// fields, messages, commands or topics bumps minor; removing or changing a name bumps major.

/** 1.2: optional repo changes and template credential confirmation (core-repo-onboarding). */
export const PROTOCOL_VERSION = { major: 1, minor: 2 } as const;

export interface ProtocolVersion {
  readonly major: number;
  readonly minor: number;
}

/** Peers interoperate iff their majors are equal; otherwise `protocol_mismatch`. */
export function isCompatible(peer: ProtocolVersion, own: ProtocolVersion = PROTOCOL_VERSION): boolean {
  return peer.major === own.major;
}
