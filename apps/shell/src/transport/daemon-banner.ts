import { isPlainObject } from "@talktalk/protocol";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";

export function daemonMessage(value: unknown): string | null {
  if (!isPlainObject(value)) return null;
  if (value["kind"] === "incomplete" && Array.isArray(value["incomplete"])) {
    const details = value["incomplete"].flatMap((item: unknown) => {
      if (
        !isPlainObject(item) ||
        typeof item["laneId"] !== "string" ||
        !Array.isArray(item["survivors"]) ||
        !item["survivors"].every(Number.isSafeInteger)
      )
        return [];
      return [item["laneId"] + " (PID " + item["survivors"].join(", ") + ")"];
    });
    return "卸载未完成，仍在运行的任务进程为 " + details.join("、");
  }
  return null;
}

export function useDaemonBanner() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const subscription = listen<unknown>("daemon-banner", (event) => {
      if (active) setMessage(daemonMessage(event.payload));
    });
    return () => {
      active = false;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  return message;
}
