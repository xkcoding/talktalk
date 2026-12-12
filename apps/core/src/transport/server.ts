import { createServer, type ServerOptions } from "./internal-server.ts";

export type { ServerOptions } from "./internal-server.ts";

const nativeServer = createServer();

/** Production entry: kernel inspection is fixed, never accepted from caller options. */
export function serveEndpoint(options: ServerOptions) {
  return nativeServer(options);
}
