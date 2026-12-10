/* Radius scale: `?radius=heroui|gentle|balanced|crisp` (see index.css); default is the product scale.
 * Imported for its side effect by every entry (main.tsx, board.tsx). */
export const RADII = ["heroui", "gentle", "balanced", "crisp"] as const;
export const PRODUCT_RADIUS = "balanced";
const asked = new URLSearchParams(location.search).get("radius") ?? "";
document.documentElement.dataset.radius = (RADII as readonly string[]).includes(asked) ? asked : PRODUCT_RADIUS;
