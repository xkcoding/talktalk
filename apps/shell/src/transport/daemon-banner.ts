import { isPlainObject } from "@talktalk/protocol";
import { invoke } from "@tauri-apps/api/core";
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
  const code = value["code"];
  if (typeof code === "string" && /^[a-z_]{1,64}$/.test(code)) {
    if (code === "protocol_mismatch") return "界面与核心协议主版本不一致，请手动更新到同一版本。";
    if (code === "sibling_installed") return "另一个版本已安装后台服务，请先卸载该服务。";
    return "后台服务操作失败（" + code + "），请检查应用安装并重试。";
  }
  return null;
}

export function useDaemonBanner() {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let received = false;
    const subscription = listen<unknown>("daemon-banner", (event) => {
      received = true;
      if (active) setMessage(daemonMessage(event.payload));
    });
    // Subscribe before reading. A later event wins over a delayed IPC reply.
    void subscription
      .then(() => invoke<unknown>("daemon_banner"))
      .then((value) => {
        if (active && !received) setMessage(daemonMessage(value));
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  return message;
}
