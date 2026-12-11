import { Button } from "@heroui/react";
import { useState } from "react";

import { Icon } from "../icons/Icon.tsx";
import { StatusIndicator } from "./StatusIndicator.tsx";

export function MotionPreview() {
  const [done, setDone] = useState(false);
  const [darkIcon, setDarkIcon] = useState(false);

  return (
    <section className="flex flex-col gap-4 p-6" data-testid="motion-preview">
      <div className="flex items-center gap-4" data-testid="active-spinner">
        <StatusIndicator status="task.running" placement="row" />
      </div>
      <div className="flex items-center gap-4" data-testid="transition-sample">
        <StatusIndicator status={done ? "step.done" : "step.running"} placement="row" />
        <Button size="sm" variant="secondary" onPress={() => setDone((prev) => !prev)} data-testid="toggle-step">
          切换步骤状态
        </Button>
      </div>
      <div className="flex items-center gap-4" data-testid="icon-morph-sample">
        <Button
          size="sm"
          variant="tertiary"
          onPress={() => setDarkIcon((prev) => !prev)}
          data-testid="toggle-icon"
          aria-label="切换图标"
        >
          <Icon name={darkIcon ? "sun" : "moon"} />
          切换图标
        </Button>
      </div>
    </section>
  );
}
