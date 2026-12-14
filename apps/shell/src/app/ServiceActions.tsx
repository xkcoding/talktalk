import { Button } from "@heroui/react";
import { isPlainObject } from "@talktalk/protocol";
import { useState } from "react";

import { createTauriCoreControl } from "../transport/core-control.ts";

export function ServiceActions({ notify }: { readonly notify: (notice: unknown) => void }) {
  const [control] = useState(() => createTauriCoreControl());
  const [busy, setBusy] = useState(false);
  const [lanes, setLanes] = useState<string[] | null>(null);
  async function run(action: "stop" | "update" | "uninstall") {
    if (busy) return;
    setBusy(true);
    try {
      const result = await (action === "uninstall"
        ? control.uninstall(lanes?.length ? lanes : undefined)
        : control[action]());
      if (
        isPlainObject(result) &&
        result["kind"] === "confirm" &&
        Array.isArray(result["lanes"]) &&
        result["lanes"].every((id: unknown) => typeof id === "string")
      ) {
        setLanes(result["lanes"]);
        return;
      }
      setLanes(null);
      if (isPlainObject(result) && result["kind"] === "removed") notify({ code: "removed" });
      else if (isPlainObject(result) && result["forced"] === true) notify({ code: "forced" });
      else notify(result);
    } catch (error) {
      setLanes(null);
      notify(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="relative text-ui"
      onToggle={(event) => {
        if (!event.currentTarget.open) setLanes(null);
      }}
    >
      <summary className="cursor-pointer">后台服务</summary>
      <div className="bg-background border-separator absolute right-0 z-20 mt-2 flex w-64 flex-col gap-2 rounded-lg border p-3 shadow-lg">
        {lanes === null ? (
          <>
            <Button size="sm" isDisabled={busy} onPress={() => void run("update")}>
              安装已暂存的核心更新
            </Button>
            <Button size="sm" isDisabled={busy} variant="secondary" onPress={() => void run("stop")}>
              停止后台服务
            </Button>
            <Button size="sm" isDisabled={busy} variant="tertiary" onPress={() => setLanes([])}>
              卸载后台服务…
            </Button>
          </>
        ) : (
          <>
            <p className="break-words">
              {lanes.length
                ? "卸载将结束以下任务进程，是否继续？" + lanes.join("、")
                : "卸载后台服务并保留本地数据和设置？"}
            </p>
            <Button size="sm" isDisabled={busy} onPress={() => void run("uninstall")}>
              {lanes.length ? "结束任务并卸载" : "确认卸载"}
            </Button>
            <Button size="sm" isDisabled={busy} variant="secondary" onPress={() => setLanes(null)}>
              取消
            </Button>
          </>
        )}
      </div>
    </details>
  );
}
