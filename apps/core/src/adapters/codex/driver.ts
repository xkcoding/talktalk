import type {
  AgentDriver,
  Capabilities,
  InstanceConfig,
  OpResult,
  Readiness,
  StartRequest,
  SourceRef,
} from "../contract.ts";
import { readinessFrom, refuse } from "../contract.ts";
import { CodexDriverDiscovery, publicReadiness } from "./driver-readiness.ts";
import { prepareLaunch, type CodexLaunch, type LaunchContext } from "./launch.ts";
import { CodexPolicy } from "./policy.ts";
import { sameSession } from "./request-state.ts";
import { createCodexRuntime, type RuntimeOptions } from "./session-runtime.ts";
import { executableVersion, type InspectCodex } from "./version.ts";

const CAPABILITIES: Capabilities = {
  driver: "codex",
  testedVersions: ["0.177.3"],
  resume: true,
  cancel: true,
  structuredQuestions: true,
  approvalCoverage: { exec: "gated", write: "gated", network: "gated", sandbox_widen: "gated" },
  ownSandbox: "no",
  outerSandbox: "yes",
  configIsolation: "enforced",
  toolDenialEndsTurn: "unknown",
};
export function codexCapabilities(): Capabilities {
  return structuredClone(CAPABILITIES);
}
export interface DriverBinding extends Omit<RuntimeOptions, "request" | "policy" | "capabilities" | "readiness"> {
  readonly context: LaunchContext;
  readonly mandate: unknown;
  readonly inspect: InspectCodex;
  readonly installed: boolean;
  readonly loggedIn: boolean;
  /** The host installs stream-aware raw-journal redaction before native stdout exists. */
  readonly journalRedactionInstalled: true;
  subscribe(line: (line: string, source: SourceRef) => void, end: () => void): () => void;
  launch(command: CodexLaunch): Promise<void>;
}
export interface DriverHost {
  probe(
    instance: InstanceConfig,
  ): Promise<Pick<DriverBinding, "context" | "inspect" | "installed" | "loggedIn" | "mandate">>;
  bind(request: StartRequest): Promise<DriverBinding>;
}
/** Host-only discovery and launch: no PATH search, credentials reads, downloads or uncontained spawn. */
export class CodexDriver extends CodexDriverDiscovery implements AgentDriver {
  readonly kind = "codex";
  readonly host: DriverHost;
  constructor(host: DriverHost) {
    super();
    this.host = host;
  }
  capabilities(): Capabilities {
    return codexCapabilities();
  }
  async verify(instance: InstanceConfig) {
    const probe = await this.host.probe(instance);
    const policy = CodexPolicy.from(probe.context.identity, probe.context.profile, probe.mandate);
    if (!policy.ok) return policy;
    return this.certify(
      instance,
      probe.context,
      probe.installed ? await executableVersion(probe.context, probe.inspect) : undefined,
      policy.value,
      policy.value.capabilities(this.capabilities()),
      probe.installed,
      probe.loggedIn,
    );
  }
  async discover(instance: InstanceConfig): Promise<Readiness> {
    try {
      const checked = await this.verify(instance);
      if (checked.ok) return publicReadiness(checked.value);
    } catch {
      /* Discovery failure reports not ready, never a fabricated version. */
    }
    return readinessFrom(instance, this.capabilities(), { installed: false, loggedIn: false });
  }
  async start(request: StartRequest) {
    let binding: DriverBinding | undefined;
    try {
      binding = await this.host.bind(request);
      if (
        request.instance.driver !== this.kind ||
        request.identity.instanceId !== request.instance.instanceId ||
        !sameSession(binding.context.identity, request.identity) ||
        binding.context.profile.agentRealPath !== request.ports.laneControl.agentRealPath ||
        !binding.journalRedactionInstalled ||
        binding.redact.stream === undefined
      )
        return refuse("not_ready", "codex_host_binding_invalid");
      const policy = CodexPolicy.from(request.identity, binding.context.profile, binding.mandate);
      if (!policy.ok) return policy;
      const capabilities = policy.value.capabilities(this.capabilities());
      const checked = this.certify(
        request.instance,
        binding.context,
        await executableVersion(binding.context, binding.inspect),
        policy.value,
        capabilities,
        binding.installed,
        binding.loggedIn,
      );
      if (!checked.ok || checked.value.status !== "ready" || checked.value.detectedVersion === undefined)
        return refuse("not_ready", "codex_version_or_login_not_ready");
      const readiness = checked.value,
        version = checked.value.detectedVersion;
      const launch = await prepareLaunch(binding.context, binding.inspect, readiness);
      if (!launch.ok) return launch;
      const host = binding;
      let unsubscribe: (() => void) | undefined;
      const created = await createCodexRuntime({
        ...host,
        request,
        policy: policy.value,
        readiness,
        capabilities,
        stop: () => {
          unsubscribe?.();
          host.stop();
        },
      });
      if (!created.ok) return created;
      const runtime = created.value;
      unsubscribe = host.subscribe(
        (line, source) => {
          void runtime.session.receive(line, source);
        },
        () => runtime.session.eof(),
      );
      try {
        await host.launch(launch.value);
        const initialized = await runtime.initialize(version);
        const started: OpResult<unknown> = initialized.ok ? await runtime.lifecycle.start(host.effect()) : initialized;
        if (!started.ok) {
          unsubscribe?.();
          await runtime.session.close();
          return started;
        }
        return { ok: true as const, value: runtime.session };
      } catch {
        unsubscribe?.();
        await runtime.session.close();
        return refuse("transport_lost", "codex_start_failed");
      }
    } catch {
      binding?.stop();
      return refuse("not_ready", "codex_host_unavailable");
    }
  }
}
