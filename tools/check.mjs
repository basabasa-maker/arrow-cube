// 公開してよい状態かをまとめて検査する。使い方: node tools/check.mjs
// 盤面:全レベルが読める・最後まで解ける・空白なし・81以降は外から見えないマスが0。部品(levels/parts)と boards.json が一致する。
// 版:js/version.js・更新履歴の先頭・sw.js の番号がそろっている。
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { levelConfig, decodeBoard, trace, MAX_LEVEL } from '../js/game.js';
import { APP_VERSION, CHANGELOG } from '../js/version.js';
import { hiddenCount } from './visibility.mjs';

const at = (p) => new URL('../' + p, import.meta.url);
const boards = JSON.parse(readFileSync(at('levels/boards.json'), 'utf8'));

function checkLevel(L) {
  if (!boards[L]) return '盤面が無い';
  const g = decodeBoard(levelConfig(L), boards[L]);
  if (!g) return '読めない(形を変えたのに盤面を作り直していない)';
  const part = at(`levels/parts/L${L}.json`);
  if (!existsSync(part)) return `levels/parts/L${L}.json が無い`;
  if (JSON.stringify(JSON.parse(readFileSync(part, 'utf8')).data) !== JSON.stringify(boards[L])) return '部品と boards.json が違う';
  const { S, arrows, edgesMark } = g;
  const occ = new Int32Array(S.cells.length).fill(-1);
  for (const a of arrows) for (const c of a.cells) { if (occ[c] >= 0) return '矢印が重なっている'; occ[c] = a.id; }
  const holes = occ.reduce((t, v, i) => t + (v < 0 && !S.turn.has(i) ? 1 : 0), 0);
  if (holes) return `空白のマス${holes}`;
  let left = arrows.slice(), removed = 0;
  while (left.length) {
    const before = left.length;
    left = left.filter((a) => {
      if ((a.ice || 0) > removed || !trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells)).ok) return true;
      a.cells.forEach((c) => (occ[c] = -1)); removed++; return false;
    });
    if (left.length === before) return `解けない(${left.length}本残る)`;
  }
  if (L >= 81) { const h = hiddenCount(S); if (h) return `外から見えないマス${h}`; }
  return '';
}

if (!isMainThread) {
  parentPort.on('message', (L) => { let why; try { why = checkLevel(L); } catch (e) { why = String(e); } parentPort.postMessage([L, why]); });
} else {
  const ng = [];
  const sw = /SW_BUILD = '([^']+)'/.exec(readFileSync(at('sw.js'), 'utf8'))?.[1];
  if (sw !== APP_VERSION) ng.push(`版:sw.js が ${sw}、version.js が ${APP_VERSION}`);
  if (CHANGELOG[0].version !== APP_VERSION) ng.push(`版:更新履歴の先頭が ${CHANGELOG[0].version}、version.js が ${APP_VERSION}`);
  let next = MAX_LEVEL;   // 重い後半から
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, () => new Promise((res, rej) => {
    const w = new Worker(new URL(import.meta.url));
    const give = () => { if (next >= 1) w.postMessage(next--); else { w.terminate(); res(); } };
    w.on('message', ([L, why]) => { if (why) ng.push(`レベル${L}:${why}`); give(); });
    w.on('error', rej);
    give();
  })));
  if (ng.length) { console.error('不合格\n' + ng.join('\n')); process.exit(1); }
  console.log(`合格:${MAX_LEVEL}面、版 ${APP_VERSION}`);
}
