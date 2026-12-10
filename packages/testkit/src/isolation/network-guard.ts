// Network guard: tests may talk to loopback and Unix sockets only.
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

import { field, isObject, patchFunction, replaceBuiltin } from "./replace-module.ts";
import type { ViolationLog } from "./violations.ts";

const FIX =
  'Tests are loopback-only: serve a local fake with Bun.serve({ hostname: "127.0.0.1", port: 0 }) or replay a recorded transcript';

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    h === "::ffff:127.0.0.1"
  );
}

/** Host of a node-style connect/request call, or undefined for Unix sockets. */
function connectHost(args: unknown[]): string | undefined {
  const [first, second] = args;
  if (typeof first === "string" && !/^\d+$/.test(first)) {
    if (first.includes("://")) return new URL(first).hostname;
    return undefined; // Unix socket path.
  }
  if (first instanceof URL) return first.hostname;
  if (typeof first === "number" || typeof first === "string") return typeof second === "string" ? second : "localhost";
  if (
    field(first, "path") !== undefined ||
    field(first, "socketPath") !== undefined ||
    field(first, "unix") !== undefined
  ) {
    return undefined;
  }
  const host = field(first, "hostname") ?? field(first, "host");
  return typeof host === "string" ? host.replace(/:\d+$/, "") : "localhost";
}

export function installNetworkGuard(log: ViolationLog): void {
  const check = (api: string, host: string | undefined): void => {
    if (host !== undefined && !isLoopbackHost(host)) throw log.record("network", `${api}(${host})`, FIX);
  };
  const checkUrl = (api: string, value: unknown): void => {
    const raw = value instanceof Request ? value.url : value instanceof URL ? value.href : String(value);
    const url = URL.parse(raw);
    if (url === null) return;
    if (["http:", "https:", "ws:", "wss:"].includes(url.protocol)) check(api, url.hostname);
  };

  const realFetch = globalThis.fetch;
  const guardedFetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
    if (field(args[1], "unix") === undefined) checkUrl("fetch", args[0]);
    return realFetch.apply(this, args);
  };
  globalThis.fetch = Object.assign(guardedFetch, realFetch);

  globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
    construct(target, args: unknown[], newTarget) {
      checkUrl("WebSocket", args[0]);
      const socket: WebSocket = Reflect.construct(target, args, newTarget);
      return socket;
    },
  });

  patchFunction(
    Bun,
    "connect",
    (original) =>
      function (this: unknown, ...args: unknown[]) {
        const hostname = field(args[0], "hostname");
        if (field(args[0], "unix") === undefined) check("Bun.connect", typeof hostname === "string" ? hostname : "");
        return original.apply(this, args);
      },
  );
  // Servers bind to loopback: default the hostname, refuse anything else.
  for (const name of ["serve", "listen"]) {
    patchFunction(
      Bun,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          const options = args[0];
          if (isObject(options) && field(options, "unix") === undefined) {
            const hostname = field(options, "hostname");
            if (hostname === undefined) args[0] = { ...options, hostname: "127.0.0.1" };
            else check(`Bun.${name}`, typeof hostname === "string" ? hostname : "");
          }
          return original.apply(this, args);
        },
    );
  }

  const guardConnect = (target: object, label: string, name: string) =>
    patchFunction(
      target,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          check(`${label}.${name}`, connectHost(args));
          return original.apply(this, args);
        },
    );
  guardConnect(net, "net", "connect");
  guardConnect(net, "net", "createConnection");
  guardConnect(net.Socket.prototype, "net.Socket", "connect");
  guardConnect(tls, "tls", "connect");
  for (const [module, label] of [
    [http, "http"],
    [https, "https"],
  ] as const) {
    guardConnect(module, label, "request");
    guardConnect(module, label, "get");
  }

  const guardLookup = (target: object, label: string, name: string) =>
    patchFunction(
      target,
      name,
      (original) =>
        function (this: unknown, ...args: unknown[]) {
          if (typeof args[0] === "string") check(`${label}.${name}`, args[0]);
          return original.apply(this, args);
        },
    );
  for (const name of Object.keys(dns)) {
    if (name === "lookup" || name.startsWith("resolve")) {
      guardLookup(dns, "dns", name);
      guardLookup(dns.promises, "dns.promises", name);
    }
  }

  replaceBuiltin(["node:net", "net"], net);
  replaceBuiltin(["node:tls", "tls"], tls);
  replaceBuiltin(["node:http", "http"], http);
  replaceBuiltin(["node:https", "https"], https);
  replaceBuiltin(["node:dns", "dns"], dns);
  replaceBuiltin(["node:dns/promises", "dns/promises"], dns.promises);
}
