// Generated from motion.json by `bun run tokens:build`. Do not edit.
// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;
// runMs + css are the CSS linear() approximation used by tokens.css.
export const springs = {
  "default": {
    "duration": 0.45,
    "bounce": 0,
    "stiffness": 194.955,
    "damping": 27.925,
    "dampingRatio": 1,
    "runMs": 476,
    "css": "linear(0, 0.0124, 0.0444, 0.0897, 0.1436, 0.2023, 0.2631, 0.324, 0.3835, 0.4406, 0.4947, 0.5454, 0.5923, 0.6356, 0.6751, 0.7111, 0.7437, 0.7731, 0.7995, 0.8231, 0.8442, 0.863, 0.8797, 0.8944, 0.9075, 0.9191, 0.9292, 0.9382, 0.9461, 0.953, 0.9591, 0.9644, 0.969, 0.9731, 0.9766, 0.9797, 0.9824, 0.9847, 0.9868, 0.9885, 1)"
  },
  "enter": {
    "duration": 0.4,
    "bounce": 0.1,
    "stiffness": 246.74,
    "damping": 28.274,
    "dampingRatio": 0.9,
    "runMs": 327,
    "css": "linear(0, 0.0076, 0.0283, 0.059, 0.0971, 0.1407, 0.1879, 0.2373, 0.2878, 0.3383, 0.3881, 0.4366, 0.4834, 0.5281, 0.5705, 0.6105, 0.648, 0.6829, 0.7153, 0.7451, 0.7726, 0.7977, 0.8207, 0.8415, 0.8603, 0.8774, 0.8927, 0.9064, 0.9187, 0.9296, 0.9393, 0.9479, 0.9555, 0.9622, 0.968, 0.9732, 0.9776, 0.9815, 0.9848, 0.9877, 1)"
  },
  "snappy": {
    "duration": 0.3,
    "bounce": 0.15,
    "stiffness": 438.649,
    "damping": 35.605,
    "dampingRatio": 0.85,
    "runMs": 214,
    "css": "linear(0, 0.0059, 0.0221, 0.0467, 0.0779, 0.1142, 0.1543, 0.1972, 0.2417, 0.2872, 0.333, 0.3784, 0.4231, 0.4666, 0.5086, 0.549, 0.5875, 0.624, 0.6585, 0.6909, 0.7213, 0.7495, 0.7757, 0.7999, 0.8222, 0.8427, 0.8614, 0.8785, 0.894, 0.908, 0.9206, 0.9319, 0.9421, 0.9511, 0.9592, 0.9663, 0.9726, 0.9781, 0.9828, 0.987, 1)"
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
  "instant": 100,
  "fast": 150,
  "base": 200,
  "enter": 250,
  "spin": 900
} as const;

export const reducedMotion = {
  "$comment": "Applied under prefers-reduced-motion: reduce and :root[data-motion=\"reduced\"]. Springs are replaced by a short opacity-friendly curve and all travel (translate/scale distance multiplier) drops to 0.",
  "springCurve": "standard",
  "springDuration": "fast",
  "travel": 0
} as const;

/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */
export const iconMorph = {
  "duration": 0.3,
  "bounce": 0.1,
  "stiffness": 438.649,
  "damping": 37.699,
  "settleMs": 384
} as const;

export type SpringName = keyof typeof springs;
export type CurveName = keyof typeof curves;
export type DurationName = keyof typeof durations;
