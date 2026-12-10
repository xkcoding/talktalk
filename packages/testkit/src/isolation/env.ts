// Credential scrub: the test process keeps an allowlist of environment variables only.

const ALLOWED = new Set([
  "CI",
  "COLORTERM",
  "FORCE_COLOR",
  "GITHUB_ACTIONS",
  "LANG",
  "LOGNAME",
  "NODE_ENV",
  "NO_COLOR",
  "PATH",
  "SHELL",
  "TERM",
  "TZ",
  "USER",
]);
const ALLOWED_PREFIXES = ["LC_", "TT_"];
// Even an allowlisted name is dropped when it looks like a credential.
const CREDENTIAL_NAME = /TOKEN|SECRET|PASSW|API_?KEY|PRIVATE|CREDENTIAL|AUTH|COOKIE|SESSION/i;

export function isAllowedEnvName(name: string): boolean {
  if (CREDENTIAL_NAME.test(name)) return false;
  return ALLOWED.has(name) || ALLOWED_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Removes every non-allowlisted variable in place; returns the removed names. */
export function scrubEnv(env: Record<string, string | undefined>): string[] {
  const removed: string[] = [];
  for (const name of Object.keys(env)) {
    if (!isAllowedEnvName(name)) {
      delete env[name];
      removed.push(name);
    }
  }
  return removed;
}
