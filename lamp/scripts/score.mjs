// Engagement reliability and latency from a live session.
//
// Protocol (about 5 minutes, one person, real camera):
//   1. npm start, open the page, click "Wake Lumi". Click the 3-D view so keys reach the page.
//   2. Press 1 the moment you start looking at the lamp, 0 the moment you look away or leave.
//      Alternate ~20 s blocks: look at it / look at the keyboard / look at a phone /
//      turn your head away / leave the frame / short glances (< 0.5 s) at it.
//   3. Talk to it a few times (for latency), then: npm run score
//
// Ground truth = your keypresses. Prediction = the lamp is ENGAGED. The first second
// after each label change is skipped so your own reaction time is not scored.
const URL = process.env.METRICS_URL || 'http://127.0.0.1:8765/metrics';
const m = await (await fetch(URL)).json();
const labels = m.labels || [];
const ev = m.engagement || [];
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
const q = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]) : null; };

// Engagement state over time, rebuilt from the brain's event log.
const STATE = { engaged: true, drifting: false, disengaged: false, lost: false, aware: false };
const stateAt = (t) => { let s = false; for (const e of ev) { if (e.t > t) break; if (e.type in STATE) s = STATE[e.type]; } return s; };

if (labels.length < 2) {
  console.log('No labels yet: press 1 / 0 in the page while you look at / away from the lamp (see header of this file).');
} else {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  const toEngage = [], toDrift = [];
  let falseGreets = 0;
  for (let i = 0; i < labels.length; i++) {
    const { t, v } = labels[i]; const end = labels[i + 1]?.t ?? Date.now();
    for (let s = t + 1000; s < end; s += 100) {
      const pred = stateAt(s);
      if (v && pred) tp++; else if (!v && pred) fp++; else if (!v) tn++; else fn++;
    }
    const first = ev.find((e) => e.t >= t && e.t < end && e.type === (v ? 'engaged' : 'drifting'));
    if (first) (v ? toEngage : toDrift).push(first.t - t);
    if (!v) falseGreets += ev.filter((e) => e.type === 'engaged' && e.fresh && e.t > t + 1000 && e.t < end).length;
  }
  const n = tp + fp + tn + fn;
  console.log(`engagement over ${(n / 10).toFixed(0)} s of labelled time, ${labels.length} label changes`);
  console.log(`  precision ${pct(tp, tp + fp)}   recall ${pct(tp, tp + fn)}   accuracy ${pct(tp + tn, n)}`);
  console.log(`  time to engage   median ${q(toEngage, 0.5)} ms  p90 ${q(toEngage, 0.9)} ms  (n=${toEngage.length})`);
  console.log(`  time to drift    median ${q(toDrift, 0.5)} ms  p90 ${q(toDrift, 0.9)} ms  (n=${toDrift.length})`);
  console.log(`  greetings while not looking: ${falseGreets}`);
}

const turns = m.turns || [];
if (turns.length) {
  const col = (k) => turns.map((t) => t[k]);
  console.log(`\nlatency over ${turns.length} turns (LLM ${m.llm?.mode})`);
  for (const k of ['firstVoiceMs', 'llmMs', 'visionMs', 'planMs', 'verifyMs']) {
    const xs = col(k).filter(Number.isFinite);
    if (xs.length) console.log(`  ${k.padEnd(13)} median ${q(xs, 0.5)} ms  p90 ${q(xs, 0.9)} ms  (n=${xs.length})`);
  }
}
console.log(`\nperception: ${JSON.stringify({ faceHz: m.perception?.faceHz, inferMs: m.perception?.inferMs, renderFps: m.perception?.renderFps })}`);
console.log(`brain: ${JSON.stringify(m.brainProcess)}   cloud usage (lifetime): ${JSON.stringify(m.llm?.lifetime)}`);
