import { encodeUlid } from "@talktalk/protocol";
import { useEffect, useState } from "react";

import { AppFrame, createModuleRegistry } from "../app/index.ts";
import { createShellChannelClient } from "../transport/channel.ts";
import { isConnectionStale } from "../transport/connection.ts";
import { registerWorkSurfaces } from "./register.tsx";

/** The change the flow transcripts dispatch; the live shell has no change source yet (no protocol topic lists them). */
const FLOW_CHANGES = ["add-approval-relay"] as const;

function randomIds() {
  return {
    next(): string {
      const bytes = new Uint8Array(10);
      crypto.getRandomValues(bytes);
      return encodeUlid(Date.now(), bytes);
    },
  };
}

/**
 * Dev/test-only (`?demo=work-surfaces-flow`): the real channel client, C4 module registry and app
 * frame with C14's destinations, as in the live shell, plus a change list so dispatch is reachable.
 * `work-surfaces-flow.spec.ts` drives it through the Tauri IPC shim with recorded transcripts.
 */
export function WorkSurfacesFlowDemo() {
  const [client] = useState(() =>
    createShellChannelClient({
      clock: { nowMs: () => Date.now(), now: () => new Date().toISOString() },
      ids: randomIds(),
    }),
  );
  const [registry] = useState(() => {
    const created = createModuleRegistry();
    registerWorkSurfaces(created, client, { changes: FLOW_CHANGES });
    return created;
  });
  const [conn, setConn] = useState(() => client.getConnection());

  useEffect(() => {
    const off = client.onConnection(setConn);
    void client.connect();
    return () => {
      off();
      void client.close();
    };
  }, [client]);

  return <AppFrame registry={registry} stale={isConnectionStale(conn)} asOf={conn.staleSince} />;
}
