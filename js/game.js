// 盤面の論理(描画なし)
// 立体は「小さな立方体(ボクセル)」の集まり。表面の1マス = ボクセルの露出した1面。
// 方向番号: 0:+x 1:-x 2:+y 3:-y 4:+z 5:-z

export const DIRS = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
export const neg = (i) => i ^ 1;
const axisOf = (i) => i >> 1;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------- 立体と表面 ----------
export class Surface {
  constructor(boxes) {
    let mx = 0, my = 0, mz = 0;
    for (const [x, y, z, w, h, d] of boxes) {
      mx = Math.max(mx, x + w); my = Math.max(my, y + h); mz = Math.max(mz, z + d);
    }
    this.size = [mx, my, mz];
    this.solidArr = new Uint8Array(mx * my * mz);
    for (const [x, y, z, w, h, d] of boxes)
      for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) for (let k = z; k < z + d; k++)
        this.solidArr[(i * my + j) * mz + k] = 1;

    this.cells = [];          // {p:[x,y,z], n}
    this.cellIndex = new Map();
    for (let i = 0; i < mx; i++) for (let j = 0; j < my; j++) for (let k = 0; k < mz; k++) {
      if (!this.solid(i, j, k)) continue;
      for (let n = 0; n < 6; n++) {
        const d = DIRS[n];
        if (!this.solid(i + d[0], j + d[1], k + d[2])) {
          this.cellIndex.set(cellKey([i, j, k], n), this.cells.length);
          this.cells.push({ p: [i, j, k], n });
        }
      }
    }
    this.buildEdges();
  }

  solid(x, y, z) {
    const [mx, my, mz] = this.size;
    if (x < 0 || y < 0 || z < 0 || x >= mx || y >= my || z >= mz) return false;
    return this.solidArr[(x * my + y) * mz + z] === 1;
  }
  solidV(v) { return this.solid(v[0], v[1], v[2]); }
  cellId(p, n) { const id = this.cellIndex.get(cellKey(p, n)); return id === undefined ? -1 : id; }

  // 表面上を1マス進む
  step(p, n, dir) {
    const d = DIRS[dir], nv = DIRS[n];
    const q = add(p, d), r = add(q, nv);
    if (this.solidV(r)) return { kind: 'concave', p: r, n: neg(dir), dir: n, edge: edgeKey(p, nv, d) };
    if (this.solidV(q)) return { kind: 'flat', p: q, n, dir };
    return { kind: 'convex', p: p.slice(), n: dir, dir: neg(n), edge: edgeKey(p, nv, d) };
  }

  tangentDirs(n) { const a = axisOf(n); return [0, 1, 2, 3, 4, 5].filter((i) => axisOf(i) !== a); }

  // 角(辺)を線ごとにまとめる
  buildEdges() {
    this.edges = new Map();   // edgeKey -> {kind, line, mid:[2x], axis}
    this.lines = new Map();   // lineKey -> {kind, keys:[]}
    this.cells.forEach((c) => {
      for (const dir of this.tangentDirs(c.n)) {
        const s = this.step(c.p, c.n, dir);
        if (s.kind === 'flat' || this.edges.has(s.edge)) continue;
        const mid = s.edge.split(',').map(Number);
        const axis = 3 - axisOf(c.n) - axisOf(dir);
        const others = [0, 1, 2].filter((a) => a !== axis).map((a) => mid[a]);
        const line = `${s.kind}|${axis}|${others.join(',')}`;
        this.edges.set(s.edge, { kind: s.kind, line, mid, axis });
        if (!this.lines.has(line)) this.lines.set(line, { kind: s.kind, keys: [] });
        this.lines.get(line).keys.push(s.edge);
      }
    });
  }
}

export const cellKey = (p, n) => `${p[0]},${p[1]},${p[2]},${n}`;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
// 辺の中点(座標を2倍した整数)
const edgeKey = (p, n, d) => `${2 * p[0] + 1 + n[0] + d[0]},${2 * p[1] + 1 + n[1] + d[1]},${2 * p[2] + 1 + n[2] + d[2]}`;

// ---------- 矢印の進路 ----------
// 頭から前へたどる。occ: マス→矢印番号(-1は空き)。selfSet: 自分の体のマス。
// 戻り値 {ok, steps:[{id,kind}], exit:'flat'|'lift', blockedBy, blockedAt}
export function trace(S, head, dir, edgesMark, occ, selfSet, ignoreId = -1) {
  const steps = [];
  let p = S.cells[head].p, n = S.cells[head].n, d = dir;
  const limit = S.cells.length + 4;
  for (let k = 0; k < limit; k++) {
    const s = S.step(p, n, d);
    const mark = s.edge ? edgesMark.get(s.edge) : undefined;
    if (s.kind === 'convex' && mark !== 'blue') {
      return finishFlight(S, steps, p, n, d, 'flat');
    }
    if (s.kind === 'concave' && mark === 'gold') {
      return finishFlight(S, steps, p, n, d, 'lift');
    }
    const id = S.cellId(s.p, s.n);
    if (selfSet && selfSet.has(id)) return { ok: false, steps, reason: 'self' };
    if (occ[id] >= 0 && occ[id] !== ignoreId) return { ok: false, steps, blockedBy: occ[id], blockedAt: id };
    steps.push({ id, kind: s.kind });
    p = s.p; n = s.n; d = s.dir;
  }
  return { ok: false, steps, reason: 'loop' };
}

function finishFlight(S, steps, p, n, d, exit) {
  // 空へ飛ぶ道に立体そのものが無いか確認
  const nv = DIRS[n], dv = DIRS[d];
  const range = Math.max(...S.size) + 2;
  for (let t = 1; t <= range; t++) {
    const v = exit === 'flat'
      ? [p[0] + nv[0] + dv[0] * t, p[1] + nv[1] + dv[1] * t, p[2] + nv[2] + dv[2] * t]
      : [p[0] + nv[0] * t, p[1] + nv[1] * t, p[2] + nv[2] * t];
    if (S.solidV(v)) return { ok: false, steps, reason: 'wall' };
  }
  return { ok: true, steps, exit, lastP: p, lastN: n, lastDir: d };
}

// ---------- レベル設定 ----------
const PATTERNS = {
  L:      [[0,0,0],[1,0,0],[0,1,0]],
  T:      [[0,0,0],[1,0,0],[2,0,0],[1,1,0]],
  stairs: [[0,0,0],[1,0,0],[2,0,0],[1,1,0],[2,1,0],[2,2,0]],
  plus:   [[1,0,0],[0,1,0],[1,1,0],[2,1,0],[1,2,0]],
  U:      [[0,0,0],[1,0,0],[2,0,0],[0,1,0],[2,1,0]],
  L3:     [[0,0,0],[1,0,0],[0,1,0],[0,0,1]],
  tower:  [[0,0,0],[1,0,0],[0,0,1],[1,0,1],[0,1,0],[0,2,0]],
  bridge: [[0,0,0],[0,1,0],[1,1,0],[2,1,0],[2,0,0],[1,1,1]],
  corner: [[0,0,0],[1,0,0],[0,1,0],[0,0,1],[1,1,0],[1,0,1],[0,1,1]],
  zig:    [[0,0,0],[1,0,0],[1,1,0],[2,1,0],[2,1,1],[2,2,1]],
};
// 難易度は5レベルごとに1段上がる(全6段・レベル30まで)。
// 段の中では難しさは同じで、形だけが変わる。
export const MAX_LEVEL = 30;
const TIERS = [
  // shapes: 'cube:n' | 'box:w,h,d' | パターン名。u = 箱1個の大きさ(マス数)
  // 後の段ほどマスが細かい → 画面上の線は細く、矢印は多くなる。ハートは段が上がると増える。
  { name: '立方体',     shapes: ['cube:5', 'cube:5', 'cube:5', 'cube:5', 'cube:5'], maxLen: 5,  tangle: 0.1,  blue: 0, gold: 0, lives: 2 },
  { name: '立方体',     shapes: ['cube:6', 'box:7,6,6', 'cube:6', 'box:6,7,6', 'cube:7'], maxLen: 7, tangle: 0.25, blue: 0, gold: 0, lives: 2 },
  { name: '直方体',     shapes: ['box:9,7,7', 'box:10,6,7', 'box:8,8,8', 'box:11,6,6', 'box:9,8,8'], maxLen: 9, tangle: 0.4, blue: 0, gold: 0, lives: 3 },
  { name: '組み立て形', shapes: ['L', 'T', 'L', 'T', 'U'], u: 5, maxLen: 10, tangle: 0.5, blue: 2, gold: 0, lives: 3 },
  { name: '組み立て形', shapes: ['stairs', 'L3', 'plus', 'U', 'tower'], u: 6, maxLen: 12, tangle: 0.65, blue: 4, gold: 0, lives: 4 },
  { name: '組み立て形', shapes: ['bridge', 'corner', 'zig', 'stairs', 'plus'], u: 6, maxLen: 14, tangle: 0.8, blue: 5, gold: 3, lives: 5 },
];

export function levelConfig(level) {
  const L = Math.max(1, Math.min(MAX_LEVEL, level));
  const tierIndex = Math.floor((L - 1) / 5);
  const t = TIERS[tierIndex];
  const shape = t.shapes[(L - 1) % 5];
  let boxes;
  if (shape.startsWith('cube:')) { const n = +shape.slice(5); boxes = [[0, 0, 0, n, n, n]]; }
  else if (shape.startsWith('box:')) { const [w, h, d] = shape.slice(4).split(',').map(Number); boxes = [[0, 0, 0, w, h, d]]; }
  else boxes = PATTERNS[shape].map(([i, j, k]) => [i * t.u, j * t.u, k * t.u, t.u, t.u, t.u]);
  return {
    level: L, tier: tierIndex + 1, boxes, blue: t.blue, gold: t.gold, lives: t.lives,
    maxLen: t.maxLen, minLen: 2, tangle: t.tangle, seed: L * 104729 + 7, shapeName: t.name,
  };
}

// ---------- 盤面の自動生成 ----------
// 逆順に置いていく:新しい矢印は、すでに置いた矢印にぶつからず外へ出られる場合だけ置く。
// → 置いた順の逆に外せば必ず解ける。
// 難しさの評価:毎回「今外せる矢印」を全部外したとき何手番かかるか(深さ)と、
// 最初に外せる矢印の割合。深いほど・割合が低いほど難しい。
export function evaluate(g) {
  const { S, arrows, edgesMark } = g;
  const occ = new Int32Array(S.cells.length).fill(-1);
  arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));
  const left = new Set(arrows.map((a) => a.id));
  let depth = 0, firstFree = 0;
  while (left.size) {
    const free = [...left].filter((i) => trace(S, arrows[i].cells[arrows[i].cells.length - 1], arrows[i].dir, edgesMark, occ, new Set(arrows[i].cells)).ok);
    if (!free.length) return { depth: -1, freeRatio: 1 };
    if (!depth) firstFree = free.length;
    depth++;
    free.forEach((i) => { arrows[i].cells.forEach((c) => (occ[c] = -1)); left.delete(i); });
  }
  return { depth, freeRatio: firstFree / arrows.length };
}

// 候補をいくつも作り、いちばん難しい盤面を採用する(後の段ほど候補を多く)
export function generate(cfg) {
  const count = 1 + Math.round(cfg.tangle * 15);
  let best = null;
  for (let i = 0; i < count; i++) {
    const g = generateOnce(cfg, cfg.seed + i * 7777);
    const e = evaluate(g);
    if (e.depth < 0) continue;
    const score = e.depth + 12 * (1 - e.freeRatio) + g.arrows.length * 0.03;
    if (!best || score > best.score) best = { g, score, e };
  }
  best.g.stats = best.e;
  return best.g;
}

function generateOnce(cfg, seed) {
  const rng = mulberry32(seed);
  const S = new Surface(cfg.boxes);

  // 色つきの角
  const edgesMark = new Map();
  const convexLines = [], concaveLines = [];
  for (const [k, l] of S.lines) (l.kind === 'convex' ? convexLines : concaveLines).push(k);
  shuffle(convexLines, rng); shuffle(concaveLines, rng);
  convexLines.slice(0, cfg.blue).forEach((k) => S.lines.get(k).keys.forEach((e) => edgesMark.set(e, 'blue')));
  concaveLines.slice(0, cfg.gold).forEach((k) => S.lines.get(k).keys.forEach((e) => edgesMark.set(e, 'gold')));

  const occ = new Int32Array(S.cells.length).fill(-1);
  const arrows = [];

  const tryGrow = (start) => {
    const startDirs = shuffle(S.tangentDirs(S.cells[start].n).slice(), rng);
    let best = null;
    // 後半ほど候補を多く試し、いちばん「ふさぐ」形を選ぶ
    const tries = 2 + Math.round(cfg.tangle * 6);
    for (let attempt = 0; attempt < tries; attempt++) {
      const sd = startDirs[attempt % startDirs.length];
      const target = cfg.minLen + Math.floor(rng() * (cfg.maxLen - cfg.minLen + 1));
      const cells = [start], dirs = [sd];
      const inPath = new Set([start]);
      let cur = { p: S.cells[start].p, n: S.cells[start].n, dir: sd };
      while (cells.length < target) {
        const c = S.cells[cells[cells.length - 1]];
        // まっすぐを優先、たまに曲がる
        const opts = shuffle(S.tangentDirs(c.n).filter((x) => x !== neg(cur.dir)), rng);
        // 後半ほど曲がりくねる
        if (rng() < 0.65 - 0.4 * cfg.tangle) { opts.splice(opts.indexOf(cur.dir), 1); opts.unshift(cur.dir); }
        let moved = false;
        for (const od of opts) {
          const s = S.step(cur.p, cur.n, od);
          const id = S.cellId(s.p, s.n);
          if (id < 0 || occ[id] >= 0 || inPath.has(id)) continue;
          cells.push(id); dirs.push(s.dir); inPath.add(id);
          cur = { p: s.p, n: s.n, dir: s.dir };
          moved = true; break;
        }
        if (!moved) break;
      }
      // 長い方から、外へ出られる長さを探す。後半は「出口までの道が長い」矢印を優先
      for (let len = cells.length; len >= cfg.minLen; len--) {
        const body = cells.slice(0, len);
        const tr = trace(S, body[len - 1], dirs[len - 1], edgesMark, occ, new Set(body));
        if (tr.ok) {
          // blocks = この矢印がふさぐ「先に置いた矢印の通り道」の数。多いほど外す順番が深くなる
          let blocks = 0;
          for (const c of body) blocks += lane[c];
          let turns = 0;
          for (let i = 2; i < len; i++) if (dirs[i] !== dirs[i - 1] && S.cells[body[i]].n === S.cells[body[i - 1]].n) turns++;
          const score = len + cfg.tangle * (6 * blocks + 1.5 * tr.steps.length + 1.5 * turns) + rng();
          if (!best || score > best.score) best = { cells: body, dir: dirs[len - 1], score };
          break;
        }
      }
    }
    return best;
  };

  // lane[c] = そのマスを通って外へ出る矢印の数。ここに置くと、その矢印をふさげる。
  const lane = new Int32Array(S.cells.length);
  const pickStart = () => {
    const empties = [];
    for (let i = 0; i < occ.length; i++) if (occ[i] < 0 && !dead[i]) empties.push(i);
    if (!empties.length) return -1;
    if (rng() < cfg.tangle) {
      let best = -1, bv = -1;
      for (let t = 0; t < 24; t++) {
        const c = empties[Math.floor(rng() * empties.length)];
        if (lane[c] > bv) { bv = lane[c]; best = c; }
      }
      return best;
    }
    return empties[Math.floor(rng() * empties.length)];
  };
  const dead = new Uint8Array(S.cells.length);
  for (let guard = 0; guard < S.cells.length * 3; guard++) {
    const start = pickStart();
    if (start < 0) break;
    const a = tryGrow(start);
    if (!a) { dead[start] = 1; continue; }
    a.id = arrows.length;
    a.cells.forEach((c) => (occ[c] = a.id));
    const tr = trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, null, a.id);
    tr.steps.forEach((st) => lane[st.id]++);
    arrows.push(a);
  }
  return { S, arrows, edgesMark, cfg };
}
