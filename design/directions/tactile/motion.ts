// Generated from motion.json by `bun run tokens:build`. Do not edit.
// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;
// runMs + css are the CSS linear() approximation used by tokens.css.
export const springs = {
  "default": {
    "duration": 0.45,
    "bounce": 0.06,
    "stiffness": 194.955,
    "damping": 26.25,
    "dampingRatio": 0.94,
    "runMs": 411,
    "css": "linear(0, 0.0094, 0.0344, 0.0709, 0.1155, 0.1655, 0.2187, 0.2734, 0.3283, 0.3822, 0.4346, 0.4847, 0.5323, 0.5771, 0.6189, 0.6576, 0.6934, 0.7262, 0.7562, 0.7835, 0.8083, 0.8306, 0.8508, 0.8688, 0.8849, 0.8993, 0.9122, 0.9235, 0.9336, 0.9424, 0.9503, 0.9571, 0.9631, 0.9684, 0.973, 0.977, 0.9804, 0.9834, 0.986, 0.9882, 1)"
  },
  "enter": {
    "duration": 0.42,
    "bounce": 0.18,
    "stiffness": 223.801,
    "damping": 24.534,
    "dampingRatio": 0.82,
    "runMs": 402,
    "css": "linear(0, 0.0104, 0.0383, 0.0794, 0.1299, 0.1867, 0.2474, 0.3099, 0.3725, 0.434, 0.4934, 0.5499, 0.6031, 0.6526, 0.6982, 0.7399, 0.7776, 0.8116, 0.8419, 0.8688, 0.8924, 0.913, 0.9308, 0.9461, 0.9592, 0.9702, 0.9794, 0.987, 0.9932, 0.9982, 1.0021, 1.0052, 1.0074, 1.009, 1.0101, 1.0108, 1.0111, 1.0111, 1.0109, 1.0105, 1)"
  },
  "snappy": {
    "duration": 0.3,
    "bounce": 0.28,
    "stiffness": 438.649,
    "damping": 30.159,
    "dampingRatio": 0.72,
    "runMs": 316,
    "css": "linear(0, 0.0126, 0.0466, 0.0965, 0.1578, 0.2266, 0.2996, 0.3741, 0.4481, 0.5197, 0.5879, 0.6516, 0.7103, 0.7636, 0.8113, 0.8535, 0.8903, 0.922, 0.9489, 0.9713, 0.9896, 1.0043, 1.0158, 1.0245, 1.0307, 1.0349, 1.0373, 1.0383, 1.0382, 1.0372, 1.0355, 1.0332, 1.0307, 1.0279, 1.0251, 1.0222, 1.0194, 1.0168, 1.0142, 1.0119, 1)"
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
  "enter": 260,
  "spin": 900
} as const;

export const reducedMotion = {
  "springCurve": "standard",
  "springDuration": "fast",
  "travel": 0
} as const;

/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */
export const iconMorph = {
  "duration": 0.26,
  "bounce": 0.15,
  "stiffness": 584,
  "damping": 41.082,
  "settleMs": 367
} as const;

export type SpringName = keyof typeof springs;
export type CurveName = keyof typeof curves;
export type DurationName = keyof typeof durations;
