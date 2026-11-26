// End-to-end test: starts its own brain (MOCK LLM, temp data dir, spare port), drives
// a real headless Chrome/Chromium/Edge through the demo flow with a fake camera and
// the sim-attention keys, and asserts on what the character actually did.
//   npm run e2e            (BROWSER=/path/to/chrome to override discovery)
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import WebSocket from 'ws';
import { findBrowser } from './browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'out');
const PORT = Number(process.env.E2E_PORT || 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.mkdirSync(OUT, { recursive: true });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-e2e-'));
const brainLog = [];
const brain = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  env: { ...process.env, LAMP_MOCK: '1', PORT: String(PORT), LAMP_DATA: data }, stdio: ['ignore', 'pipe', 'pipe'] });
brain.stdout.on('data', (d) => brainLog.push(String(d))); brain.stderr.on('data', (d) => brainLog.push(String(d)));
let browser;
const checks = [];
const check = (name, fn) => { fn(); checks.push(name); console.log('ok -', name); };

try {
  for (let i = 0; i < 50 && !brainLog.join('').includes('listening'); i++) await sleep(100);

  const foreign = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { origin: 'http://evil.example' });
    ws.on('open', () => { ws.close(); resolve('accepted'); });
    ws.on('error', () => resolve('rejected'));
  });
  check('rejects a WebSocket from a foreign origin (no drive-by API spending)', () => assert.equal(foreign, 'rejected'));
  const bad = await fetch(`${BASE}/%`);
  check('malformed URL is a 400, not a crash', () => assert.equal(bad.status, 400));
  const src = await fetch(`${BASE}/shared/llm.js`);
  check('server source outside the shared geometry module is not served', () => assert.equal(src.status, 404));

  const exe = findBrowser();
  if (!exe) throw new Error('no Chrome/Chromium/Edge found; set BROWSER=/path/to/browser');
  browser = await puppeteer.launch({ executablePath: exe, headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [])] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${BASE}/?autostart=1&sim=1`);
  await sleep(4000);
  const state = () => page.$eval('#chip', (e) => e.textContent);
  const events = () => page.$eval('#log', (e) => e.innerText);
  const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });

  await shot('0-sleep');
  await page.keyboard.press('a'); await page.keyboard.press('1'); await sleep(3500);
  const s1 = await state();
  check(`person attends -> ENGAGED (got ${s1})`, () => assert.equal(s1, 'ENGAGED'));
  await shot('1-engaged');
  await sleep(4500); await shot('2-after-greeting');

  await page.type('#text', 'look at this and remember it'); await page.keyboard.press('Enter'); await sleep(6000);
  const mem = await page.$eval('#memory', (e) => e.innerText);
  check('observe stores the object in scene memory', () => assert.match(mem, /red mug/));
  await shot('3-observe');

  await page.type('#text', 'shine your light on the mug'); await page.keyboard.press('Enter'); await sleep(10000);
  const ev = await events();
  check('goal runs plan -> act -> verify and passes the geometric check', () => assert.match(ev, /verify #1: done=true/));
  await shot('4-goal');

  await page.type('#text', 'what colour was the thing I showed you?'); await page.keyboard.press('Enter'); await sleep(5000);
  const caps = await page.$eval('#captions', (e) => e.innerText);
  check('answers a later question from memory', () => assert.match(caps, /red/i));

  await page.$eval('#text', (e) => e.blur()); await page.keyboard.press('l'); await page.keyboard.press('0'); await sleep(6000);
  const s2 = await state();
  check(`looking away -> DRIFTING (got ${s2})`, () => assert.ok(['DRIFTING', 'AWARE'].includes(s2)));
  await shot('5-drift');

  const metrics = await (await fetch(`${BASE}/metrics`)).json();
  fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));
  check('per-turn latency is recorded', () => assert.ok(metrics.turns.length >= 3 && metrics.turns.every((t) => Number.isFinite(t.llmMs))));
  check('no uncaught errors in the page', () => assert.deepEqual(pageErrors, []));
  const score = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'score.mjs')], { env: { ...process.env, METRICS_URL: `${BASE}/metrics` } }).toString();
  fs.writeFileSync(path.join(OUT, 'score.txt'), score);
  check('score script computes reliability from labels', () => assert.match(score, /precision \d/));

  // Body-side failsafe: kill the brain and the page must park the lamp by itself.
  brain.kill(); await sleep(4500);
  const parked = await events();
  check('brain loss -> body parks itself within ~3 s', () => assert.match(parked, /parking the lamp/));
  await shot('6-parked');
  console.log(`\n${checks.length} e2e checks passed (browser: ${path.basename(exe)}); screenshots + metrics.json in test/out/`);
} catch (e) {
  console.error('E2E FAILED:', e.message);
  console.error('--- brain log ---\n' + brainLog.join('').slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  brain.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
