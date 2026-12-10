/** Synthetic v1 corpus; these values are fabricated and never authenticate anywhere. */
export const SECRET_CORPUS = [
  { name: "provider-key", text: "value sk-synthetic123456789 end", secret: "sk-synthetic123456789" },
  { name: "project-key", text: "sk-proj-synthetic123456789", secret: "sk-proj-synthetic123456789" },
  { name: "anthropic-key", text: "sk-ant-synthetic123456789", secret: "sk-ant-synthetic123456789" },
  { name: "github-key", text: "ghp_synthetic123456789", secret: "ghp_synthetic123456789" },
  { name: "github-pat", text: "github_pat_synthetic123456789", secret: "github_pat_synthetic123456789" },
  { name: "aws-key", text: "AKIA0000000000000000", secret: "AKIA0000000000000000" },
  { name: "google-key", text: "AIzaSynthetic0000000000000000", secret: "AIzaSynthetic0000000000000000" },
  { name: "bearer", text: "Authorization: Bearer synthetic-bearer-value\n", secret: "synthetic-bearer-value" },
  { name: "basic", text: "Proxy-Authorization: Basic c3ludGhldGljOm9ubHk=\n", secret: "c3ludGhldGljOm9ubHk=" },
  { name: "cookie", text: "Cookie: session=synthetic-cookie; other=synthetic\n", secret: "synthetic-cookie" },
  { name: "set-cookie", text: "Set-Cookie: session=synthetic-set-cookie; Secure\n", secret: "synthetic-set-cookie" },
  {
    name: "private-key",
    text: "-----BEGIN PRIVATE KEY-----\nsynthetic-key-material\n-----END PRIVATE KEY-----",
    secret: "synthetic-key-material",
  },
  { name: "assignment", text: "api_key=synthetic-assigned-value", secret: "synthetic-assigned-value" },
  { name: "quoted-assignment", text: 'password="synthetic spaced value"', secret: "synthetic spaced value" },
  { name: "unicode-exact", text: "start 合成凭据🪷无格式 end", secret: "合成凭据🪷无格式", exact: true },
  {
    name: "plain-exact",
    text: "start opaque-synthetic-sentinel end",
    secret: "opaque-synthetic-sentinel",
    exact: true,
  },
] as const;
export const BENIGN_CORPUS = [
  "The key is stored in Keychain.",
  "task_00000000000000000000000001",
  "Authorization requires owner consent.",
  "Cookie settings are available.",
  "sk-short",
  "token count: 128",
  "api_key documentation",
  "你好，世界 🪷",
  "already [redacted]",
] as const;
