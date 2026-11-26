// HTTP + WebSocket host for the brain. Serves the browser "body/senses" app and
// the URDF/mesh, and relays JSON messages to/from the Character.
import './env.js'; // must be first: loads .env before other modules read process.env
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Character } from './character.js';
import { LLM } from './llm.js';
import { Memory } from './memory.js';

export const PROTOCOL_VERSION = 1;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || '127.0.0.1';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.stl': 'model/stl', '.urdf': 'application/xml', '.task': 'application/octet-stream', '.png': 'image/png' };
const MOUNTS = { '/robot/': path.join(ROOT, 'robot'), '/shared/': path.join(ROOT, 'server'), '/': path.join(ROOT, 'web') };
// Only the brain's own page may drive it. Without this, any website open in the same
// browser could connect to ws://127.0.0.1 and spend API credits or wipe memory.
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, ...(process.env.LAMP_ORIGINS || '').split(',').filter(Boolean)]);

const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent(req.url.split('?')[0]); } catch { res.statusCode = 400; return res.end(); }
  if (url === '/metrics' || url === '/healthz') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(url === '/healthz' ? { ok: true, llm: llm.mock ? 'mock' : 'cloud', page: !!(sock && sock.readyState === 1) } : currentMetrics(), null, 2));
  }
  if (url.startsWith('/shared/') && url !== '/shared/actions.js') { res.statusCode = 404; return res.end(); } // only the geometry module is shared
  const mount = Object.keys(MOUNTS).find((m) => url.startsWith(m) && m !== '/') || '/';
  const rel = url === '/' ? 'index.html' : url.slice(mount.length);
  const file = path.normalize(path.join(MOUNTS[mount], rel));
  if (!file.startsWith(MOUNTS[mount] + path.sep)) { res.statusCode = 403; return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(buf);
  });
});

const DATA = process.env.LAMP_DATA || path.join(ROOT, 'data');
const memory = new Memory(path.join(DATA, 'memory.json'));
const llm = new LLM({ usageFile: path.join(DATA, 'usage.json') });
let character = null;
let sock = null;

function currentMetrics() {
  const cpu = process.cpuUsage(); const mem = process.memoryUsage();
  return {
    llm: { mode: llm.mock ? 'mock' : 'cloud', mockReason: llm.mockReason, session: llm.stats, lifetime: llm.budget.used,
      caps: { calls: llm.budget.maxCalls, tokens: llm.budget.maxTokens } },
    brainProcess: { cpuUserSec: cpu.user / 1e6, cpuSysSec: cpu.system / 1e6, rssMB: +(mem.rss / 1048576).toFixed(1), uptimeSec: Math.round(process.uptime()) },
    perception: character?.metrics.perception, turns: character?.metrics.turns, engagement: character?.metrics.engage, labels: character?.metrics.labels,
  };
}

const wss = new WebSocketServer({
  server, path: '/ws', maxPayload: 4 * 1024 * 1024, // a 640px JPEG frame is ~60 KB; 4 MB is generous
  verifyClient: ({ origin }) => ALLOWED_ORIGINS.has(origin),
});
wss.on('connection', (ws) => {
  // Single body/senses client. A newer page replaces the old one; the old page is told
  // why (close code 4000) so it does not reconnect and kick the new one in a loop.
  if (sock && sock.readyState === 1) sock.close(4000, 'replaced');
  character?.dispose();
  sock = ws;
  ws.isAlive = true;
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const ch = character = new Character({ send, llm, memory, log });
  log('page connected; LLM mode:', llm.mock ? `MOCK (${llm.mockReason})` : 'cloud');
  send({ type: 'welcome', v: PROTOCOL_VERSION });
  send({ type: 'ui.state', state: 'ABSENT', attn: 0, busy: false, llm: llm.mock ? 'MOCK' : 'cloud' });
  send({ type: 'ui.memory', objects: Object.values(memory.objects) });
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', (e) => log('socket error', e.message));
  ws.on('message', (d) => {
    let m;
    try { m = JSON.parse(d.toString()); } catch { return log('bad message: not JSON'); }
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return log('bad message: no type');
    if (m.type === 'hello' && m.v !== PROTOCOL_VERSION) { log('protocol mismatch', m.v); return ws.close(4001, 'protocol version'); }
    try { ch.onMessage(m); } catch (e) { log('message handler failed', m.type, e.message); }
  });
  ws.on('close', () => { log('page disconnected'); if (character === ch) { ch.dispose(); character = null; } });
});
// Heartbeat: drop half-open sockets so commands fail fast instead of waiting out timeouts.
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 5000).unref();

server.listen(PORT, HOST, () => log(`Lumi brain listening on http://${HOST}:${PORT}  (LLM: ${llm.mock ? `MOCK - ${llm.mockReason}` : 'cloud'})`));
