// Generated from motion.json by `bun run tokens:build`. Do not edit.
// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;
// runMs + css are the CSS linear() approximation used by tokens.css.
export const springs = {
  "default": {
    "duration": 0.4,
    "bounce": 0,
    "stiffness": 246.74,
    "damping": 31.416,
    "dampingRatio": 1,
    "runMs": 424,
    "css": "linear(0, 0.0124, 0.0445, 0.0901, 0.1441, 0.2029, 0.2639, 0.3249, 0.3845, 0.4417, 0.4958, 0.5465, 0.5935, 0.6367, 0.6762, 0.7122, 0.7447, 0.7741, 0.8004, 0.824, 0.845, 0.8638, 0.8804, 0.8951, 0.9081, 0.9196, 0.9298, 0.9387, 0.9465, 0.9534, 0.9594, 0.9647, 0.9693, 0.9733, 0.9768, 0.9799, 0.9826, 0.9849, 0.9869, 0.9887, 1)"
  },
  "enter": {
    "duration": 0.36,
    "bounce": 0.05,
    "stiffness": 304.617,
    "damping": 33.161,
    "dampingRatio": 0.95,
    "runMs": 338,
    "css": "linear(0, 0.0099, 0.0361, 0.0742, 0.1205, 0.1722, 0.2268, 0.2828, 0.3387, 0.3934, 0.4463, 0.4967, 0.5443, 0.5889, 0.6304, 0.6688, 0.704, 0.7363, 0.7656, 0.7922, 0.8163, 0.8379, 0.8574, 0.8748, 0.8903, 0.904, 0.9163, 0.9271, 0.9367, 0.9451, 0.9525, 0.959, 0.9647, 0.9697, 0.974, 0.9778, 0.981, 0.9838, 0.9863, 0.9884, 1)"
  },
  "snappy": {
    "duration": 0.26,
    "bounce": 0.1,
    "stiffness": 584,
    "damping": 43.499,
    "dampingRatio": 0.9,
    "runMs": 213,
    "css": "linear(0, 0.0077, 0.0284, 0.0592, 0.0975, 0.1412, 0.1885, 0.2381, 0.2886, 0.3392, 0.3891, 0.4377, 0.4845, 0.5293, 0.5718, 0.6118, 0.6492, 0.6841, 0.7165, 0.7463, 0.7737, 0.7988, 0.8217, 0.8424, 0.8612, 0.8782, 0.8935, 0.9071, 0.9194, 0.9302, 0.9399, 0.9485, 0.956, 0.9626, 0.9684, 0.9735, 0.9779, 0.9818, 0.9851, 0.9879, 1)"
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
  "instant": 90,
  "fast": 140,
  "base": 180,
  "enter": 220,
  "spin": 800
} as const;

export const reducedMotion = {
  "springCurve": "standard",
  "springDuration": "fast",
  "travel": 0
} as const;

/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */
export const iconMorph = {
  "duration": 0.22,
  "bounce": 0.05,
  "stiffness": 815.67,
  "damping": 54.264,
  "settleMs": 350
} as const;

export type SpringName = keyof typeof springs;
export type CurveName = keyof typeof curves;
export type DurationName = keyof typeof durations;
