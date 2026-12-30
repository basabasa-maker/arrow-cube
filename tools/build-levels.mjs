// 盤面を事前に作って levels/boards.json に書き出す(公開物には含めるが、アプリからは使わない)。
// 使い方: node tools/build-levels.mjs [開始レベル] [終了レベル]   … 1レベルずつ別の処理で並べて作る
// 各盤面は書き出す前に検査する:全部外せるか(数字の氷も含めて)、空白が無いか、面の向きの偏り。
import { levelConfig, generate, encodeBoard, decodeBoard, trace, faceDirCounts, MAX_LEVEL } from '../js/game.js';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { hiddenCount } from './visibility.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'levels');
const partDir = process.env.PART_DIR || join(outDir, 'parts');

export function verify(g) {
  const { S, arrows, edgesMark } = g;
  const occ = new Int32Array(S.cells.length).fill(-1);
  const used = new Uint8Array(S.cells.length);
  for (const a of arrows) for (const c of a.cells) {
    if (occ[c] >= 0) return { ok: false, why: '重なり' };
    occ[c] = a.id; used[c] = 1;
  }
  let holes = 0;
  for (let i = 0; i < used.length; i++) if (!used[i] && !(S.turn && S.turn.has(i))) holes++;
  const left = new Set(arrows.map((a) => a.id));
  let removed = 0, depth = 0;
  while (left.size) {
    const free = [...left].filter((id) => { const a = arrows[id]; return (a.ice || 0) <= removed && trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells)).ok; });
    if (!free.length) return { ok: false, why: '解けない', left: left.size };
    // 1手ずつ外す(数字の氷は1本ごとに減る)
    const id = free[0];
    arrows[id].cells.forEach((c) => (occ[c] = -1)); left.delete(id); removed++; depth++;
  }
  // 外から見えないマスがある盤面は出さない(推理できず運任せになるため)。
  // 74〜80の一部は小さな見えにくい所が残るが、遊び終えた面なので作り直していない。81以降は0が条件。
  const hidden = hiddenCount(S);
  if (hidden && g.cfg && g.cfg.level >= 81) return { ok: false, why: `見えないマス${hidden}`, hidden };
  let big = 0, bad = 0;
  for (const v of faceDirCounts(g).values()) { const t = v.reduce((x, y) => x + y, 0); if (t < 8) continue; big++; if (Math.max(...v) / t > 0.4) bad++; }
  return { ok: holes === 0, why: holes ? `空白${holes}` : '', holes, hidden, big, bad };
}

// only を渡すと、その番号の候補だけを作って L<番号>.try<only>.json に書く(大きい面を候補ごとに並べて作るため)
async function buildOne(L, only = null) {
  const base = levelConfig(L);
  const t0 = Date.now();
  // 事前に作るので、種を変えて盤面を何通りも作り、検査に通ったものから
  // 「面の向きの偏りが少なく、外す順が深い」ものを採る
  // 61以降は立体が大きく1回が重いので、試す数を減らす
  const TRIES = +(process.env.TRIES || (L > 60 ? 2 : 6));
  let best = null;
  for (let j = only ?? 0; j < (only === null ? TRIES : only + 1); j++) {
    const cfg = { ...base, seed: base.seed + j * 1000003, candidates: L > 60 ? base.candidates : base.final ? 16 : 10, rbBudget: 3000 };
    const g = generate(cfg);
    // 検査は書き出して読み直した盤面で行う(読み書きの食い違いも見つける)
    const data = encodeBoard(g);
    const back = decodeBoard(base, JSON.parse(JSON.stringify(data)));
    const v = back ? verify(back) : { ok: false, why: '読み直し失敗' };
    const st = g.stats;
    const score = (v.ok ? 0 : -1000) + st.depth + 30 * (1 - st.freeRatio) - 40 * (v.big ? v.bad / v.big : 0);
    const info = { L, try: j, arrows: g.arrows.length, depth: st.depth, free: +st.freeRatio.toFixed(3), ice: g.arrows.filter((a) => a.ice).length, turns: g.S.turn ? g.S.turn.size : 0, cells: g.S.cells.length, ...v, score: +score.toFixed(1) };
    if (!best || score > best.score) best = { score, info, data };
  }
  best.info.ms = Date.now() - t0;
  mkdirSync(partDir, { recursive: true });
  writeFileSync(join(partDir, only === null ? `L${L}.json` : `L${L}.try${only}.json`), JSON.stringify({ info: best.info, data: best.data }));
  console.log(JSON.stringify(best.info));
}

const arg = process.argv.slice(2);
if (arg[0] === '--one') await buildOne(+arg[1], arg[2] === undefined ? null : +arg[2]);
else {
  // 使い方2: node tools/build-levels.mjs --list 83,86,90 [並列数] … 指定したレベルだけ作り直す
  const list = arg[0] === '--list' ? arg[1].split(',').map(Number) : null;
  const from = +(arg[0] || 1), to = +(arg[1] || MAX_LEVEL), par = +((list ? arg[2] : arg[2]) || 6);
  const todo = []; if (list) todo.push(...list.sort((x, y) => y - x)); else for (let L = to; L >= from; L--) todo.push(L);   // 重い後半から始める
  // 61以降は候補ごとに別の処理へ分けて並べ、最後に点の高い方を採る
  const tries = +(process.env.TRIES || 2), split = todo.filter((L) => L > 60);
  const jobs = todo.flatMap((L) => (L > 60 ? Array.from({ length: tries }, (_, j) => [L, j]) : [[L]]));
  const run = () => new Promise((res) => {
    const job = jobs.shift(); if (!job) return res();
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), '--one', ...job.map(String)], { stdio: 'inherit' });
    p.on('exit', () => run().then(res));
  });
  await Promise.all(Array.from({ length: par }, run));
  for (const L of split) {
    const fs = Array.from({ length: tries }, (_, j) => join(partDir, `L${L}.try${j}.json`)).filter(existsSync);
    if (!fs.length) continue;
    const best = fs.map((f) => JSON.parse(readFileSync(f, 'utf8'))).sort((a, b) => b.info.score - a.info.score)[0];
    writeFileSync(join(partDir, `L${L}.json`), JSON.stringify(best));
    fs.forEach((f) => rmSync(f));
  }
  // まとめる
  const boards = {}; const report = [];
  for (let L = 1; L <= MAX_LEVEL; L++) {
    const f = join(partDir, `L${L}.json`);
    if (!existsSync(f)) continue;
    const { info, data } = JSON.parse(readFileSync(f, 'utf8'));
    report.push(info);
    if (info.ok) boards[L] = data;
  }
  writeFileSync(join(outDir, 'boards.json'), JSON.stringify(boards));
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  const ng = report.filter((r) => !r.ok);
  console.log(`書き出し ${Object.keys(boards).length}面 / 不合格 ${ng.map((r) => 'L' + r.L + ':' + r.why).join(' ') || 'なし'}`);
}
