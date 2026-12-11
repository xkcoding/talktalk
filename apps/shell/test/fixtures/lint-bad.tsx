// Intentional violations fixture for Task 1.3 / 4.3 design lint verification.
import { Copy } from "lucide-react";

export function LintBadFixture({ flag }: { readonly flag: boolean }) {
  const rawColor = "#ff0000";
  const literal = "正在发送";
  const badSpring = { stiffness: 300, preset: "snappy" };
  return (
    <div
      className="text-danger-soft-foreground"
      style={{
        color: rawColor,
        transition: "opacity 150ms ease-in-out",
        background: "var(--_private)",
      }}
      data-spring={String(badSpring.stiffness)}
    >
      <Copy />
      <Spinner />
      <svg viewBox="0 0 24 24" />
      <Icon name={flag ? "copy" : "settings"} />
      <span>{literal}</span>
    </div>
  );
}
