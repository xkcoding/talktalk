// Intentional violations fixture for Task 1.3 / 4.3 design lint verification.
export function LintBadFixture() {
  const rawColor = "#ff0000";
  const literal = "正在发送";
  return (
    <div style={{ color: rawColor }}>
      <Spinner />
      <svg viewBox="0 0 24 24" />
      <span>{literal}</span>
    </div>
  );
}
