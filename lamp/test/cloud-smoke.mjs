// Real-cloud smoke test: four billed calls (converse, look, plan, verify) against a
// synthetic desk scene, to prove model IDs, request parameters and JSON contracts
// work end to end. Counts against the same persistent usage cap as the app.
//   npm run smoke:cloud        (needs ANTHROPIC_API_KEY in .env)
import '../server/env.js';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { LLM } from '../server/llm.js';
import { findBrowser } from './browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const llm = new LLM({ usageFile: path.join(ROOT, 'data', 'usage.json') });
if (llm.mock) { console.log(`skipped: LLM is in MOCK mode (${llm.mockReason})`); process.exit(0); }
const before = { ...llm.budget.used };
if (llm.budget.used.calls + 4 > llm.budget.maxCalls) { console.log('skipped: would exceed the usage cap'); process.exit(0); }

// Draw a desk with a red mug (left) and a blue book (right) as a 640x480 JPEG.
const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
const page = await browser.newPage();
const scene = (spot) => page.evaluate((spot) => {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d');
  g.fillStyle = '#d9d4cc'; g.fillRect(0, 0, 640, 480);                       // wall
  g.fillStyle = '#8a6a4a'; g.fillRect(0, 300, 640, 180);                     // desk
  g.fillStyle = '#c62828'; g.fillRect(120, 220, 90, 110);                    // mug body
  g.lineWidth = 14; g.strokeStyle = '#c62828'; g.beginPath(); g.arc(215, 270, 28, -1.2, 1.2); g.stroke(); // handle
  g.fillStyle = '#1e4fa8'; g.fillRect(400, 280, 170, 45);                    // book
  g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif'; g.fillText('ATLAS', 445, 310);
  if (spot) { const x = spot.x * 640, y = spot.y * 480; g.strokeStyle = 'rgba(255,220,60,0.95)'; g.fillStyle = 'rgba(255,220,60,0.28)'; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 32, 0, 7); g.fill(); g.stroke(); }
  return c.toDataURL('image/jpeg', 0.8).split(',')[1];
}, spot);

const t = (label) => { const t0 = Date.now(); return () => console.log(`${label.padEnd(9)} ${Date.now() - t0} ms`); };
try {
  let done = t('converse');
  const c = await llm.converse({ utterance: 'Can you shine your light on the red mug?', memory: '(nothing remembered yet)', history: '', state: 'ENGAGED' });
  done(); console.log('  ', JSON.stringify(c)); assert.equal(c.intent, 'goal');

  const jpeg = await scene(null);
  done = t('look');
  const l = await llm.look({ jpeg, focus: 'what do you see?' });
  done(); console.log('  ', JSON.stringify(l.objects?.map((o) => `${o.color} ${o.label} ${JSON.stringify(o.box)}`)));
  assert.ok(l.objects.some((o) => /mug|cup/i.test(o.label)));

  done = t('plan');
  const p = await llm.plan({ goal: 'shine your light on the red mug', jpeg, memory: '(nothing remembered yet)' });
  done(); console.log('  ', JSON.stringify(p.target), p.steps?.length, 'steps');
  assert.ok(p.target.found && Math.abs(p.target.x - 0.26) < 0.12 && Math.abs(p.target.y - 0.57) < 0.15, 'target near the mug');

  done = t('verify');
  const v = await llm.verify({ goal: 'shine your light on the red mug', success: p.success, jpeg: await scene({ x: 0.75, y: 0.63 }), target: p.target });
  done(); console.log('  ', JSON.stringify(v));
  assert.equal(v.done, false, 'spot drawn on the book must not count as done');
  console.log('\ncloud smoke test passed');
} finally {
  await browser.close();
  const u = llm.budget.used;
  console.log(`usage this run: ${u.calls - before.calls} calls, ${u.inTokens - before.inTokens} in / ${u.outTokens - before.outTokens} out tokens; lifetime ${u.calls}/${llm.budget.maxCalls} calls`);
}
