// Behaviour tests for the brain: the real Character class driven by a fake page
// (which answers commands like the browser does) and a scripted fake LLM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Character } from '../server/character.js';
import { Memory } from '../server/memory.js';
import { LLM } from '../server/llm.js';
import { Engagement } from '../server/engagement.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A page that completes every command the way web/main.js does; the body reaches any aim exactly. */
function harness(llm) {
  const sent = [];
  let ch;
  const send = (m) => {
    sent.push(m);
    const reply = (r) => setTimeout(() => ch.onMessage(r), 5);
    if (m.type === 'say') { reply({ type: 'say.started', id: m.id }); reply({ type: 'say.done', id: m.id }); }
    if (m.type === 'body.aim' && !m.track) reply({ type: 'body.done', id: m.id, aim: { x: m.x, y: m.y }, err: 0, reachable: true });
    if (m.type === 'capture') reply({ type: 'frame', id: m.id, jpeg: 'AAAA' });
  };
  ch = new Character({ send, llm, memory: new Memory(null), log: () => {} });
  return { ch, sent, said: () => sent.filter((m) => m.type === 'say').map((m) => m.text) };
}

await test('goal: model says "done" but the spot is far from the object -> corrects, then succeeds', async () => {
  const verifies = [
    { done: true, spot_on_target: true, target_visible: true, target: { x: 0.7, y: 0.5, r: 0.05 }, spoken: 'Got it!' },
    { done: true, spot_on_target: true, target_visible: true, target: { x: 0.7, y: 0.5, r: 0.05 }, spoken: 'Got it!' },
  ];
  const llm = { mock: false, plan: async () => ({ target: { label: 'mug', found: true, x: 0.3, y: 0.5 }, success: 'spot on mug', steps: [{ action: 'aim', x: 0.3, y: 0.5 }] }),
    verify: async () => verifies.shift() };
  const { ch, sent, said } = harness(llm);
  const rec = {};
  await ch._goal({ say: 'On it.' }, 'shine on the mug', rec);
  ch.dispose();
  assert.equal(rec.verify.length, 2);
  assert.equal(rec.verify[0].done, false, 'first verify must be rejected by the geometric check');
  assert.ok(rec.verify[0].miss > 0.3);
  assert.equal(rec.verify[1].done, true);
  assert.ok(sent.some((m) => m.type === 'body.aim' && m.x === 0.7), 'corrected towards the fresh target');
  assert.equal(said().at(-1), 'Got it!');
});

await test('goal: garbage verifier output never reaches the body', async () => {
  const llm = { mock: false, plan: async () => ({ target: { found: true, x: 0.4, y: 0.4 }, steps: [] }),
    verify: async () => ({ done: false, target_visible: true, target: { x: 'NaN', y: 7 } }) };
  const { ch, sent } = harness(llm);
  await ch._goal({}, 'point at it', {});
  ch.dispose();
  for (const m of sent.filter((s) => s.type === 'body.aim')) assert.ok(Number.isFinite(m.x) && m.x >= 0 && m.x <= 1 && m.y <= 1);
});

await test('goal: a plan without a usable target position is refused, not guessed', async () => {
  const llm = { mock: false, plan: async () => ({ target: { found: true, x: null }, steps: [{ action: 'say', text: 'Hmm.' }] }), verify: async () => assert.fail('must not verify') };
  const { ch, sent } = harness(llm);
  await ch._goal({}, 'light the plant', {});
  ch.dispose();
  assert.ok(!sent.some((m) => m.type === 'body.aim'));
});

await test('stale engagement events are dropped (no greeting for someone who already left)', async () => {
  const { ch, said } = harness({ mock: true });
  let release; ch._enqueue(() => new Promise((r) => { release = r; }));   // a long turn is running
  ch.eng.state = 'ENGAGED'; ch._enqueueEngagement({ type: 'engaged', fresh: true });
  ch.eng.state = 'ABSENT';                                                 // person left before it ran
  await sleep(10); release(); await ch.queue; await sleep(20);
  ch.dispose();
  assert.equal(said().length, 0);
});

await test('turn queue is bounded: a burst of utterances cannot fan out into many API calls', async () => {
  let calls = 0;
  const llm = { mock: false, converse: async () => { calls++; await sleep(30); return { intent: 'chat', say: 'ok', emotion: 'calm' }; } };
  const { ch, sent } = harness(llm);
  for (let i = 0; i < 6; i++) ch.onMessage({ type: 'ui.text', text: 'hello ' + i });
  await sleep(400); await ch.queue;
  ch.dispose();
  assert.equal(calls, 2);
  assert.ok(sent.some((m) => m.type === 'ui.event' && /busy/.test(m.text)));
});

await test('spend guard: usage cap persists across restarts and switches to mock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-')); const file = path.join(dir, 'usage.json');
  const client = { messages: { create: async () => ({ usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: '{"intent":"chat","say":"hi","emotion":"calm"}' }] }) } };
  process.env.LAMP_MAX_CALLS = '2';
  const a = new LLM({ usageFile: file, client });
  await a.converse({ utterance: 'x', memory: '', history: '', state: 'ENGAGED' });
  await a.converse({ utterance: 'x', memory: '', history: '', state: 'ENGAGED' });
  await assert.rejects(a._call({ model: 'm', system: '', content: 'x' }), /usage cap/);
  assert.equal(a.mock, true);
  const b = new LLM({ usageFile: file, client });                      // "restart"
  assert.equal(b.mock, true); assert.equal(b.mockReason, 'usage cap reached');
  delete process.env.LAMP_MAX_CALLS;
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('spend guard: a billing/auth error stops all further cloud calls', async () => {
  let calls = 0;
  const client = { messages: { create: async () => { calls++; const e = new Error('Your credit balance is too low'); e.status = 400; throw e; } } };
  const l = new LLM({ client });
  await assert.rejects(l._call({ model: 'm', system: '', content: 'x' }));
  await assert.rejects(l._call({ model: 'm', system: '', content: 'x' }), /cloud disabled/);
  assert.equal(calls, 1); assert.equal(l.mock, true);
});

await test('memory rejects malformed vision boxes and survives a corrupt file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-')); const file = path.join(dir, 'memory.json');
  const m = new Memory(file);
  m.observe([{ label: 'mug', color: 'red', box: ['x', 0, 1, 1] }, { label: 'pen', box: [0.2, 0.2, 0.1, 0.1] }, 'junk', { label: 42 }]);
  assert.equal(Object.keys(m.objects).length, 2);
  assert.equal(Object.values(m.objects).find((o) => o.label === 'mug').center, undefined);
  assert.doesNotThrow(() => new Memory(file).summary());
  fs.writeFileSync(file, '{"objects": {trunc');
  const m2 = new Memory(file);
  assert.deepEqual(m2.objects, {});
  assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt-')), 'unreadable file kept for inspection');
  fs.rmSync(dir, { recursive: true, force: true });
});

await test('engagement recovers from a NaN attention sample', async () => {
  let t = 0; const e = new Engagement({}, () => t);
  e.update({ present: true, attn: NaN });
  for (let i = 0; i < 30; i++) { t += 100; e.update({ present: true, attn: 0.9 }); }
  assert.ok(Number.isFinite(e.attn)); assert.equal(e.state, 'ENGAGED');
});

console.log(`\n${n} brain tests passed`);
