// Generated from motion.json by `bun run tokens:build`. Do not edit.
// springs: SwiftUI Spring(duration:bounce:) params; stiffness/damping for mass 1;
// runMs + css are the CSS linear() approximation used by tokens.css.
export const springs = {
  "default": {
    "duration": 0.42,
    "bounce": 0.04,
    "stiffness": 223.801,
    "damping": 28.723,
    "dampingRatio": 0.96,
    "runMs": 404,
    "css": "linear(0, 0.0104, 0.0377, 0.0772, 0.125, 0.178, 0.234, 0.291, 0.3477, 0.403, 0.4562, 0.5068, 0.5543, 0.5987, 0.6399, 0.6778, 0.7126, 0.7443, 0.773, 0.799, 0.8225, 0.8435, 0.8623, 0.8792, 0.8941, 0.9074, 0.9192, 0.9296, 0.9388, 0.9469, 0.954, 0.9602, 0.9656, 0.9704, 0.9745, 0.9781, 0.9813, 0.984, 0.9863, 0.9883, 1)"
  },
  "enter": {
    "duration": 0.4,
    "bounce": 0.12,
    "stiffness": 246.74,
    "damping": 27.646,
    "dampingRatio": 0.88,
    "runMs": 310,
    "css": "linear(0, 0.0069, 0.0257, 0.0539, 0.0892, 0.1298, 0.1742, 0.2211, 0.2693, 0.3179, 0.3662, 0.4137, 0.4598, 0.5042, 0.5467, 0.587, 0.625, 0.6607, 0.6941, 0.7251, 0.7537, 0.7801, 0.8044, 0.8266, 0.8468, 0.8652, 0.8818, 0.8968, 0.9102, 0.9223, 0.9331, 0.9427, 0.9512, 0.9587, 0.9653, 0.9711, 0.9762, 0.9806, 0.9844, 0.9877, 1)"
  },
  "snappy": {
    "duration": 0.28,
    "bounce": 0.2,
    "stiffness": 503.551,
    "damping": 35.904,
    "dampingRatio": 0.8,
    "runMs": 284,
    "css": "linear(0, 0.0117, 0.0428, 0.0883, 0.144, 0.2063, 0.2723, 0.3397, 0.4067, 0.4719, 0.5343, 0.593, 0.6476, 0.6978, 0.7435, 0.7846, 0.8213, 0.8537, 0.8821, 0.9068, 0.9279, 0.946, 0.9612, 0.9738, 0.9842, 0.9926, 0.9992, 1.0044, 1.0083, 1.0112, 1.0132, 1.0144, 1.015, 1.0152, 1.0149, 1.0144, 1.0137, 1.0129, 1.0119, 1.0109, 1)"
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
  "enter": 240,
  "spin": 900
} as const;

export const reducedMotion = {
  "springCurve": "standard",
  "springDuration": "fast",
  "travel": 0
} as const;

/** morphicons spring for icon morphs ({ stiffness, damping }); settleMs ≤ 400 (ADR 0001 M1 exception). */
export const iconMorph = {
  "duration": 0.25,
  "bounce": 0.1,
  "stiffness": 631.655,
  "damping": 45.239,
  "settleMs": 334
} as const;

export type SpringName = keyof typeof springs;
export type CurveName = keyof typeof curves;
export type DurationName = keyof typeof durations;
