// Static holding torque for every posture and gesture peak, from the URDF's own
// inertials and effort limits. Gravity only (no payload, no acceleration term),
// which is the load a real lamp's shoulder/elbow motors carry just to hold still.
//   node test/torque.mjs           -> table
//   node test/torque.mjs --json    -> machine-readable
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSTURES, GESTURES } from '../web/motion.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const xml = fs.readFileSync(path.join(ROOT, 'robot', 'dummy_lamp_5dof.urdf'), 'utf8');
const G = 9.81;

// ---------------------------------------------------------------- URDF (minimal)
const attr = (s, tag, a) => { const m = s.match(new RegExp(`<${tag}\\b[^>]*\\b${a}="([^"]*)"`)); return m ? m[1] : null; };
const vec = (s, d = [0, 0, 0]) => (s ? s.trim().split(/\s+/).map(Number) : d);
const links = {};
for (const m of xml.matchAll(/<link name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/link>)/g)) {
  const inert = (m[2] || '').match(/<inertial>([\s\S]*?)<\/inertial>/);
  links[m[1]] = inert ? { mass: +attr(inert[1], 'mass', 'value'), com: vec(attr(inert[1], 'origin', 'xyz')) } : { mass: 0, com: [0, 0, 0] };
}
const joints = [];
for (const m of xml.matchAll(/<joint name="([^"]+)" type="([^"]+)">([\s\S]*?)<\/joint>/g)) {
  const b = m[3];
  joints.push({ name: m[1], type: m[2], parent: attr(b, 'parent', 'link'), child: attr(b, 'child', 'link'),
    xyz: vec(attr(b, 'origin', 'xyz')), rpy: vec(attr(b, 'origin', 'rpy')), axis: vec(attr(b, 'axis', 'xyz'), [0, 0, 1]),
    effort: +(attr(b, 'limit', 'effort') || 0) });
}
const SHORT = { base_yaw_joint: 'base', shoulder_pitch_joint: 'shoulder', elbow_pitch_joint: 'elbow', neck_yaw_joint: 'neck', head_pitch_joint: 'head' };

// ---------------------------------------------------------------- 3x3 math
const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const app = (R, v) => R.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function axisAngle([x, y, z], t) {
  const c = Math.cos(t), s = Math.sin(t), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
const rpyR = ([r, p, y]) => mul(axisAngle([0, 0, 1], y), mul(axisAngle([0, 1, 0], p), axisAngle([1, 0, 0], r)));

/** World pose of every link and joint for joint angles q {base, shoulder, ...}. */
function fk(q) {
  const pose = { base_link: { R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], p: [0, 0, 0] } };
  const jw = {};
  let progress = true;
  while (progress) {
    progress = false;
    for (const j of joints) {
      if (pose[j.child] || !pose[j.parent]) continue;
      const P = pose[j.parent];
      const R0 = mul(P.R, rpyR(j.rpy)); const p0 = add(P.p, app(P.R, j.xyz));
      const qj = j.type === 'revolute' ? (q[SHORT[j.name]] || 0) : 0;
      jw[j.name] = { p: p0, axis: app(R0, j.axis) };
      pose[j.child] = { R: mul(R0, axisAngle(j.axis, qj)), p: p0 };
      progress = true;
    }
  }
  return { pose, jw };
}
function subtree(link) {
  const out = [link];
  for (const j of joints) if (j.parent === link) out.push(...subtree(j.child));
  return out;
}

/** |gravity torque| about each actuated joint, N*m. */
export function holdingTorque(q) {
  const { pose, jw } = fk(q);
  const out = {};
  for (const j of joints) {
    if (j.type !== 'revolute') continue;
    let tau = 0;
    for (const l of subtree(j.child)) {
      const L = links[l]; if (!L.mass) continue;
      const c = add(pose[l].p, app(pose[l].R, L.com));
      tau += dot(jw[j.name].axis, cross(sub(c, jw[j.name].p), [0, 0, -L.mass * G]));
    }
    out[SHORT[j.name]] = Math.abs(tau);
  }
  return out;
}

// ---------------------------------------------------------------- poses
const effort = Object.fromEntries(joints.filter((j) => j.type === 'revolute').map((j) => [SHORT[j.name], j.effort]));
const pose = (p) => ({ base: 0, shoulder: p.s, elbow: p.e, neck: 0, head: p.h });
const peak = (kf) => { // largest offset reached by a gesture, joint by joint
  const o = {}; for (const [, d] of kf) for (const [k, v] of Object.entries(d)) if (Math.abs(v) > Math.abs(o[k] || 0)) o[k] = v; return o;
};
const rows = [];
for (const [name, p] of Object.entries(POSTURES)) rows.push({ name, q: pose(p) });
for (const base of ['rest', 'alert']) for (const g of ['perk', 'lean_in', 'droop', 'point']) {
  const q = pose(POSTURES[base]); for (const [k, v] of Object.entries(peak(GESTURES[g]))) q[k] += v;
  rows.push({ name: `${base}+${g}`, q });
}
// Worst case anywhere inside the soft limits (coarse grid over the pitch joints).
let worst = { shoulder: 0, elbow: 0, head: 0 };
for (let s = -0.65; s <= 0.95; s += 0.05) for (let e = -1.7; e <= 0.3; e += 0.05) for (let h = -0.8; h <= 0.6; h += 0.1) {
  const t = holdingTorque({ base: 0, shoulder: s, elbow: e, neck: 0, head: h });
  for (const k of Object.keys(worst)) worst[k] = Math.max(worst[k], t[k]);
}
rows.push({ name: 'worst in soft limits', t: worst });

const result = rows.map((r) => {
  const t = r.t || holdingTorque(r.q);
  return { pose: r.name, ...Object.fromEntries(['shoulder', 'elbow', 'head'].map((k) => [k, { nm: +t[k].toFixed(2), pct: Math.round((100 * t[k]) / effort[k]) }])) };
});

if (process.argv.includes('--json')) console.log(JSON.stringify({ effort, result }, null, 2));
else {
  console.log(`static holding torque, N*m (% of URDF effort limit: shoulder ${effort.shoulder}, elbow ${effort.elbow}, head ${effort.head})`);
  for (const r of result) console.log(r.pose.padEnd(22), ['shoulder', 'elbow', 'head'].map((k) => `${k} ${String(r[k].nm).padStart(5)} (${String(r[k].pct).padStart(3)}%)`).join('   '));
}
