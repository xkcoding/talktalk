// @talktalk/protocol — shared message schemas and state enums between the core and the shell.
//
// Skeleton only (AGENTS.md R1). This package will own the state enums that
// design/system/status.json mirrors (ADR 0002 G5); the shell reaches the core only
// through this package (ADR 0003 §2.1).

/** Wire-protocol version; bumped with the first real message schema. */
export const PROTOCOL_VERSION = 0;
