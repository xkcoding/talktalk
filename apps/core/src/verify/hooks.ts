import type { CrashPoint } from "./finalize.ts";

export type VerifyHooks = {
  checkStarted: () => void;
  finalStep: CrashPoint;
  archiveProbeInconclusive: () => boolean;
};

export const noHooks: VerifyHooks = Object.freeze({
  checkStarted() {},
  finalStep() {},
  archiveProbeInconclusive: () => false,
});

export function hooksFor(settings: { hooks?: VerifyHooks }) {
  return settings.hooks ?? noHooks;
}
