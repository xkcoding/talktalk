// Intentional negative typecheck fixture for Task 4.1: StatusIndicator props are closed.
import { StatusIndicator } from "../../src/status/StatusIndicator.tsx";

export function ClosedPropsNegativeFixture() {
  return (
    <>
      <StatusIndicator status="task.running" placement="label" color="red" />
      <StatusIndicator status="task.running" placement="label" icon="check" />
      <StatusIndicator status="task.running" placement="label" label="custom" />
      <StatusIndicator status="task.running" placement="label" className="extra" />
    </>
  );
}
