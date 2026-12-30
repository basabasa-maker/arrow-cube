// アローキューブの記録同期サーバー(依存なし)。合言葉から作った64桁の印ごとに記録を1つ保存する。
// GET /p/<id> → 記録 / PUT /p/<id> → 送られた記録と合わせて保存し、合わせた結果を返す
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 8795;
const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'data');
const ORIGINS = new Set(['https://basabasa-maker.github.io', 'http://localhost:8793']);
const MAX = 512 * 1024;
fs.mkdirSync(DIR, { recursive: true });

const read = (id) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, id + '.json'), 'utf8')); } catch { return null; } };
const write = (id, d) => { const f = path.join(DIR, id + '.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(d)); fs.renameSync(f + '.tmp', f); };

function merge(old, inc) {
  const o = old || { maxLevel: 1, level: 1, progress: null, t: 0 };
  const lv = (v) => Math.max(1, Math.min(999, v | 0));
  const out = { ...o, maxLevel: Math.max(lv(o.maxLevel), lv(inc.maxLevel)) };
  if ((+inc.t || 0) >= (+o.t || 0)) { out.level = lv(inc.level); out.progress = inc.progress ?? null; out.t = +inc.t || 0; }
  out.updated = Date.now();
  return out;
}

http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  const m = /^\/p\/([0-9a-f]{64})$/.exec(req.url || '');
  if (!m) { res.writeHead(404).end('not found'); return; }
  const id = m[1];
  const json = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(d)); };
  if (req.method === 'GET') { json(200, read(id) || {}); return; }
  if (req.method !== 'PUT') { res.writeHead(405).end(); return; }
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > MAX) { res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
  req.on('end', () => {
    if (size > MAX) return;
    let inc; try { inc = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json(400, { error: 'bad json' }); return; }
    if (!inc || typeof inc !== 'object') { json(400, { error: 'bad body' }); return; }
    const out = merge(read(id), inc);
    write(id, out);
    json(200, out);
  });
}).listen(PORT, '127.0.0.1');
