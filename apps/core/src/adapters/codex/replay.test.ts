import { expect, test } from "bun:test";

import { loadFixture } from "../../../../../packages/testkit/src/agents/replay.ts";
import { approvalVariants, replayApprovals } from "./replay-approvals.test.ts";
import { isolationVariants, replayIsolation } from "./replay-isolation.test.ts";
import { lifecycleVariants, replayLifecycle } from "./replay-lifecycle.test.ts";
import { recoveryVariants, replayRecovery } from "./replay-recovery.test.ts";
import { transportVariants, replayTransport } from "./replay-transport.test.ts";

function checkForbidden(frames: readonly unknown[]): void {
  const text = JSON.stringify(frames);
  for (const forbidden of [
    "config/read",
    "config/value/write",
    "config/batchWrite",
    "externalAgentConfig/import",
    "thread/shellCommand",
    "acceptForSession",
    "acceptWithExecpolicyAmendment",
    "applyNetworkPolicyAmendment",
  ])
    expect(text).not.toContain(forbidden);
}

test.each(approvalVariants)("matrix approval fixture %s", async (variant) => {
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`);
  expect(fixture.manifest.cliVersion).toBe("0.173.0");
  expect(fixture.manifest.provenance).toBe("synthetic");
  checkForbidden(await replayApprovals(fixture));
});

test.each(isolationVariants)("matrix isolation fixture %s", async (variant) => {
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`);
  checkForbidden(await replayIsolation(fixture));
});

test.each(transportVariants)("matrix transport fixture %s", async (variant) => {
  const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`);
  checkForbidden(await replayTransport(fixture));
});

test.each(lifecycleVariants)("matrix lifecycle fixture %s", async (variant) => {
  checkForbidden(
    await replayLifecycle(loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`)),
  );
});
test.each(recoveryVariants)("matrix recovery fixture %s", async (variant) => {
  checkForbidden(
    await replayRecovery(loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`)),
  );
});

const variants = [
  ...approvalVariants,
  ...isolationVariants,
  ...transportVariants,
  ...lifecycleVariants,
  ...recoveryVariants,
];
test("all 73 declared variants have unique pinned synthetic fixture pairs", async () => {
  expect(variants).toHaveLength(73);
  expect(new Set(variants).size).toBe(73);
  const manifest: { generatedSha256: string } = await Bun.file(`${import.meta.dir}/generator-manifest.json`).json();
  for (const variant of variants) {
    const fixture = loadFixture(`${import.meta.dir}/fixtures/codex-matrix-${variant}-0.173.0.ndjson`);
    expect(fixture.manifest.cliVersion).toBe("0.173.0");
    expect(fixture.manifest.provenance).toBe("synthetic");
    expect(fixture.manifest.protocolFingerprint).toBe(manifest.generatedSha256);
    expect(fixture.expected.length).toBeGreaterThan(0);
    expect(fixture.records.length).toBeGreaterThan(0);
  }
});
