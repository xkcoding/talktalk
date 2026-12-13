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
    if (value["count"] === 3) return "核心连续三次未能启动（" + code + "）。系统不会再自动重启，请修复后手动启动。";
    if (value["count"] === 1 || value["count"] === 2) return "无法启动核心（" + code + "）。";
    if (code === "removed") return "后台服务已卸载，macOS 会保留后台项目记录。";
    if (code === "forced") return "核心未按时退出，已强制重启。";
    if (code === "repair_required") return "后台服务的安装位置与当前应用不符。修复后，macOS 可能会提示新增后台项目。";
    if (code === "bootout_timeout") return "旧服务尚未退出，请稍后重试修复。";
    if (code === "protocol_mismatch") return "界面与核心协议主版本不一致，请手动更新到同一版本。";
    if (code === "sibling_installed") return "另一个版本已安装后台服务，请先卸载该服务。";
    return "无法完成后台服务操作（" + code + "），请检查应用安装并重试。";
  }
  return null;
}

export function useDaemonBanner(disconnected: boolean) {
  const [notice, setNotice] = useState<unknown>(null);
  const [startup, setStartup] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let received = false;
    const subscription = listen<unknown>("daemon-banner", (event) => {
      received = true;
      if (active) setNotice(event.payload);
    });
    // Subscribe before reading. A later event wins over a delayed IPC reply.
    void subscription
      .then(() => invoke<unknown>("daemon_banner"))
      .then((value) => {
        if (active && !received && !(isPlainObject(value) && "count" in value)) setNotice(value);
        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (!disconnected) return undefined;
    let active = true;
    // The channel can stay disconnected through all three launchd starts.
    // Re-read across the default throttle windows without polling forever.
    const refresh = async () => {
      const result = await invoke<unknown>("daemon_banner").catch(() => null);
      if (active) setStartup(isPlainObject(result) && "count" in result ? daemonMessage(result) : null);
    };
    const timers = [0, 1500, 12500, 25000].map((ms) => setTimeout(() => void refresh(), ms));
    return () => {
      active = false;
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [disconnected]);
  const repair =
    isPlainObject(notice) &&
    !("count" in notice) &&
    ["repair_required", "bootout_timeout", "launchctl_failed", "print_failed", "daemon_io", "daemon_busy"].includes(
      String(notice["code"]),
    );
  return { setNotice, message: daemonMessage(notice) ?? (disconnected ? startup : null), repair };
}
