import { readFileSync } from "node:fs";
import path from "node:path";

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

type DownstreamBridgeEvent =
  | {
      readonly kind: "state";
      readonly state: "connected" | "reconnecting" | "disconnected";
      readonly reason?: string;
      readonly cause?: string;
    }
  | {
      readonly kind: "frame";
      readonly frame: unknown;
    };

export interface TranscriptEntry {
  readonly dir: "core" | "client";
  readonly frame: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function loadGoldenTranscript(name: string): TranscriptEntry[] {
  const file = path.resolve(import.meta.dir, "../../src-tauri/tests/transcripts", name);
  const raw = readFileSync(file, "utf8");
  const out: TranscriptEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed) && (parsed["dir"] === "core" || parsed["dir"] === "client") && isRecord(parsed["frame"])) {
      out.push({ dir: parsed["dir"], frame: parsed["frame"] });
    }
  }
  return out;
}

export interface FakeTauriChannel {
  readonly sentFrames: unknown[];
  emit(event: DownstreamBridgeEvent): void;
  cleanup(): void;
}

/**
 * Installs a `mockIPC` handler implementing the C4 Tauri channel commands (`channel_connect`,
 * `channel_subscribe`, `channel_command`, `channel_close`) so TS client tests exercise the real
 * `@tauri-apps/api/core` `invoke` + `Channel` path.
 */
export interface FakeChannelOptions {
  readonly onCommand?: (frame: unknown) => unknown;
  readonly onSubscribe?: (frame: unknown) => unknown;
}

export function installFakeTauriChannel(options: FakeChannelOptions = {}): FakeTauriChannel {
  const createdWindow = Reflect.get(globalThis, "window") === undefined;
  if (createdWindow) {
    Reflect.set(globalThis, "window", globalThis);
  }

  let onMessage: ((event: DownstreamBridgeEvent) => void) | null = null;
  const sentFrames: unknown[] = [];

  mockIPC((cmd, args) => {
    const payload = isRecord(args) ? args : {};
    if (cmd === "channel_connect") {
      const ch = payload["onEvent"];
      if (isRecord(ch)) {
        const handler = ch["onmessage"];
        if (typeof handler === "function") {
          onMessage = (ev: DownstreamBridgeEvent) => {
            Reflect.apply(handler, ch, [ev]);
          };
        }
      }
      return null;
    }
    if (cmd === "channel_subscribe") {
      sentFrames.push(payload["frame"]);
      if (options.onSubscribe !== undefined) return options.onSubscribe(payload["frame"]);
      return null;
    }
    if (cmd === "channel_command") {
      sentFrames.push(payload["frame"]);
      if (options.onCommand !== undefined) return options.onCommand(payload["frame"]);
      return null;
    }
    if (cmd === "channel_close") {
      onMessage = null;
      return null;
    }
    throw new Error(`unexpected Tauri command: ${cmd}`);
  });

  return {
    sentFrames,
    emit(event) {
      if (onMessage !== null) onMessage(event);
    },
    cleanup() {
      clearMocks();
      if (createdWindow) {
        Reflect.deleteProperty(globalThis, "window");
      }
    },
  };
}
