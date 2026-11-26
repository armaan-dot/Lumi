// Motion vocabulary of the body: posture priors and gesture keyframes, in joint space.
// Plain data with no rendering dependency, so offline analysis (test/torque.mjs) uses
// exactly the numbers the simulated body executes.
export const POSTURES = { // [shoulder, elbow] priors; IK solves yaw/head to satisfy the aim
  sleep: { s: 0.80, e: -1.65, h: 0.55 },
  rest: { s: 0.40, e: -1.05, h: 0.0 },
  alert: { s: 0.20, e: -0.70, h: 0.0 },
};
// Gestures = additive joint offset keyframes [t, {joint: delta}] (seconds, radians).
const G = (...k) => k;
export const GESTURES = {
  nod: G([0, {}], [0.15, { head: 0.28 }], [0.35, { head: -0.1 }], [0.55, { head: 0.26 }], [0.8, {}]),
  shake: G([0, {}], [0.15, { neck: 0.4 }], [0.4, { neck: -0.4 }], [0.65, { neck: 0.3 }], [0.9, {}]),
  wiggle: G([0, {}], [0.12, { base: 0.22, neck: -0.25, head: -0.12 }], [0.36, { base: -0.22, neck: 0.25, head: 0.12 }], [0.6, { base: 0.2, neck: -0.2, head: -0.1 }], [0.84, { base: -0.15, neck: 0.15 }], [1.1, {}]),
  perk: G([0, {}], [0.25, { shoulder: -0.3, elbow: 0.35, head: -0.15 }], [1.1, { shoulder: -0.3, elbow: 0.35, head: -0.15 }], [1.6, {}]),
  droop: G([0, {}], [0.7, { shoulder: 0.35, elbow: -0.45, head: 0.3 }], [1.9, { shoulder: 0.35, elbow: -0.45, head: 0.3 }], [2.6, {}]),
  tilt: G([0, {}], [0.3, { neck: 0.35, head: 0.12 }], [1.4, { neck: 0.35, head: 0.12 }], [1.9, {}]),
  think: G([0, {}], [0.35, { head: -0.18, neck: 0.15 }], [1.0, { head: -0.18, neck: -0.15 }], [1.7, { head: -0.18, neck: 0.1 }], [2.2, {}]),
  lean_in: G([0, {}], [0.4, { shoulder: -0.32, elbow: 0.4, head: -0.1 }], [2.2, { shoulder: -0.32, elbow: 0.4, head: -0.1 }], [2.8, {}]),
  point: G([0, {}], [0.25, { shoulder: -0.18, elbow: 0.15, head: -0.12 }], [1.0, { shoulder: -0.18, elbow: 0.15, head: -0.12 }], [1.4, {}]),
};
