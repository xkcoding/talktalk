// Generated from motion.json by `bun run tokens:build`. Do not edit.
// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;
// runMs + css are the CSS linear() approximation used by tokens.css.
export const springs = {
  "default": {
    "duration": 0.46,
    "bounce": 0,
    "stiffness": 186.571,
    "damping": 27.318,
    "dampingRatio": 1,
    "runMs": 487,
    "css": "linear(0, 0.0124, 0.0444, 0.0899, 0.1438, 0.2026, 0.2634, 0.3244, 0.3839, 0.4411, 0.4952, 0.5458, 0.5928, 0.636, 0.6756, 0.7116, 0.7441, 0.7735, 0.7999, 0.8235, 0.8445, 0.8633, 0.88, 0.8947, 0.9078, 0.9193, 0.9295, 0.9384, 0.9463, 0.9532, 0.9592, 0.9645, 0.9691, 0.9732, 0.9767, 0.9798, 0.9825, 0.9848, 0.9868, 0.9886, 1)"
  },
  "enter": {
    "duration": 0.42,
    "bounce": 0,
    "stiffness": 223.801,
    "damping": 29.92,
    "dampingRatio": 1,
    "runMs": 445,
    "css": "linear(0, 0.0124, 0.0445, 0.09, 0.144, 0.2028, 0.2637, 0.3247, 0.3843, 0.4415, 0.4956, 0.5462, 0.5932, 0.6365, 0.676, 0.712, 0.7445, 0.7739, 0.8002, 0.8238, 0.8448, 0.8636, 0.8802, 0.895, 0.908, 0.9195, 0.9297, 0.9386, 0.9464, 0.9533, 0.9593, 0.9646, 0.9692, 0.9733, 0.9768, 0.9798, 0.9825, 0.9848, 0.9869, 0.9886, 1)"
  },
  "snappy": {
    "duration": 0.32,
    "bounce": 0.05,
    "stiffness": 385.531,
    "damping": 37.306,
    "dampingRatio": 0.95,
    "runMs": 301,
    "css": "linear(0, 0.0099, 0.0363, 0.0745, 0.1209, 0.1726, 0.2275, 0.2835, 0.3395, 0.3943, 0.4472, 0.4977, 0.5453, 0.59, 0.6315, 0.6698, 0.705, 0.7372, 0.7666, 0.7931, 0.8171, 0.8387, 0.8581, 0.8754, 0.8909, 0.9046, 0.9168, 0.9276, 0.9372, 0.9455, 0.9529, 0.9594, 0.965, 0.9699, 0.9742, 0.978, 0.9812, 0.984, 0.9864, 0.9885, 1)"
  }
} as const;

export const curves = {
  "standard": "cubic-bezier(0.2, 0, 0, 1)",
  "out": "cubic-bezier(0.16, 1, 0.3, 1)",
  "in": "cubic-bezier(0.4, 0, 1, 1)",
  "linear": "cubic-bezier(0, 0, 1, 1)"
} as const;

/** Milliseconds. */
export const durations = {
  "instant": 110,
  "fast": 170,
  "base": 220,
  "enter": 280,
  "spin": 1000
} as const;

export const reducedMotion = {
  "springCurve": "standard",
  "springDuration": "fast",
  "travel": 0
} as const;

/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */
export const iconMorph = {
  "duration": 0.22,
  "bounce": 0,
  "stiffness": 815.67,
  "damping": 57.12,
  "settleMs": 384
} as const;

export type SpringName = keyof typeof springs;
export type CurveName = keyof typeof curves;
export type DurationName = keyof typeof durations;
