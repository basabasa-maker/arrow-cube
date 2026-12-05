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
    // 面をまたげるのは青い角だけ。印のない出っ張った角では、その面の平面上へ飛び出す。
    if (s.kind === 'convex' && mark !== 'blue') {
      return finishFlight(S, steps, p, n, d, 'flat');
    }
    // へこんだ角(壁)には登らない。この向きの矢印は外へ出られない。
    if (s.kind === 'concave') return { ok: false, steps, reason: 'wall' };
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
// 難易度は3レベルごとに1段上がる。10・20・30はそれまでの要素を全部入れた集大成の面。
//  1〜3 段1 / 4〜6 段2 / 7〜9 段3 / 10 集大成(難関)
// 11〜13 段4 / 14〜16 段5 / 17〜19 段6 / 20 集大成(超難関)
// 21〜23 段7 / 24〜26 段8 / 27〜29 段9 / 30 集大成(超絶難関)
// easy:近い縁へ向ける矢印の割合(高いほど易しい)。straight:矢印がまっすぐ伸びやすい度合い。
export const MAX_LEVEL = 30;
const TIERS = [
  { name: '立方体',     shapes: ['cube:5', 'cube:5', 'cube:6'],                 maxLen: 4, easy: 0.6,  straight: 0.55, blue: 0, lives: 2, keys: 1 },
  { name: '立方体',     shapes: ['cube:6', 'box:7,6,6', 'cube:7'],             maxLen: 5, easy: 0.4,  straight: 0.5,  blue: 0, lives: 2, keys: 1 },
  { name: '直方体',     shapes: ['box:8,7,7', 'cube:8', 'box:9,7,8'],          maxLen: 5, easy: 0.25, straight: 0.5,  blue: 0, lives: 3, keys: 2 },
  { name: '組み立て形', shapes: ['L', 'T', 'U'], u: 6,                          maxLen: 6, easy: 0.2,  straight: 0.45, blue: 2, lives: 3, keys: 2 },
  { name: '組み立て形', shapes: ['stairs', 'L3', 'plus'], u: 6,                 maxLen: 6, easy: 0.1,  straight: 0.45, blue: 3, lives: 3, keys: 3 },
  { name: '組み立て形', shapes: ['tower', 'bridge', 'corner'], u: 6,            maxLen: 7, easy: 0.05, straight: 0.4,  blue: 4, lives: 4, keys: 3 },
  { name: '組み立て形', shapes: ['stairs', 'plus', 'U'], u: 7,                  maxLen: 7, easy: 0,    straight: 0.4,  blue: 5, lives: 4, keys: 4 },
  { name: '組み立て形', shapes: ['bridge', 'corner', 'tower'], u: 7,            maxLen: 8, easy: 0,    straight: 0.35, blue: 6, lives: 5, keys: 5 },
  { name: '組み立て形', shapes: ['zig', 'stairs', 'bridge'], u: 8,                maxLen: 8, easy: 0,    straight: 0.35, blue: 6, lives: 5, keys: 5 },
];
// 集大成の面
const FINALS = {
  10: { name: '集大成', label: '難関',     shape: 'cube:10', maxLen: 6, easy: 0, straight: 0.45, blue: 0, lives: 3, keys: 4 },
  20: { name: '集大成', label: '超難関',   shape: 'corner', u: 7, maxLen: 7, easy: 0, straight: 0.4, blue: 6, lives: 4, keys: 5 },
  30: { name: '集大成', label: '超絶難関', shape: 'corner', u: 8, maxLen: 9, easy: 0, straight: 0.35, blue: 9, lives: 5, keys: 7 },
};

export function levelConfig(level) {
  const L = Math.max(1, Math.min(MAX_LEVEL, level));
  let t, shape, tierIndex;
  if (FINALS[L]) { t = FINALS[L]; shape = t.shape; tierIndex = L / 10 * 3; }
  else {
    const before = Math.floor(L / 10);            // それまでに通った集大成の数
    const k = L - 1 - before;                      // 集大成を除いた通し番号(0〜26)
    tierIndex = Math.floor(k / 3);
    t = TIERS[tierIndex];
    shape = t.shapes[k % 3];
  }
  let boxes;
  if (shape.startsWith('cube:')) { const n = +shape.slice(5); boxes = [[0, 0, 0, n, n, n]]; }
  else if (shape.startsWith('box:')) { const [w, h, d] = shape.slice(4).split(',').map(Number); boxes = [[0, 0, 0, w, h, d]]; }
  else boxes = PATTERNS[shape].map(([i, j, k]) => [i * t.u, j * t.u, k * t.u, t.u, t.u, t.u]);
  return {
    level: L, tier: tierIndex + 1, boxes, blue: t.blue, lives: t.lives, label: t.label || '', final: !!FINALS[L],
    maxLen: t.maxLen, minLen: 2, easy: t.easy, straight: t.straight, keys: t.keys,
    candidates: FINALS[L] ? 10 : 3 + tierIndex, seed: L * 104729 + 7, shapeName: t.name,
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
  const fill = arrows.reduce((t, a) => t + a.cells.length, 0) / S.cells.length;
  return { depth, freeRatio: firstFree / arrows.length, fill, dirBias: dirBias(g), ...unlocks(g) };
}

// 面ごとの向きの偏り:各面で最も多い向きが占める割合の平均(4方向に均等なら0.25)
const faceOf = (c) => c.n * 4096 + c.p[c.n >> 1];
export function dirBias(g) {
  const faces = new Map();
  for (const a of g.arrows) {
    const k = faceOf(g.S.cells[a.cells[a.cells.length - 1]]);
    if (!faces.has(k)) faces.set(k, [0, 0, 0, 0, 0, 0]);
    faces.get(k)[a.dir]++;
  }
  let sum = 0, n = 0;
  for (const v of faces.values()) {
    const tot = v.reduce((x, y) => x + y, 0);
    if (tot < 4) continue;
    sum += Math.max(...v) / tot * tot; n += tot;
  }
  return n ? sum / n : 0.25;
}

// 鍵の効き目:各矢印について「最初にぶつかる相手」を数え、多くの矢印をふさいでいる線を調べる
function unlocks(g) {
  const { S, arrows, edgesMark } = g;
  const occ = new Int32Array(S.cells.length).fill(-1);
  arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));
  const cnt = new Map();
  for (const a of arrows) {
    const tr = trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells));
    if (!tr.ok && tr.blockedBy !== undefined) cnt.set(tr.blockedBy, (cnt.get(tr.blockedBy) || 0) + 1);
  }
  const top = [...cnt.values()].sort((x, y) => y - x).slice(0, 3);
  return { topUnlocks: top };
}

// 候補をいくつも作り、いちばん難しい盤面を採用する(後の段ほど候補を多く)
export function generate(cfg) {
  const count = cfg.candidates || 4;
  let best = null;
  for (let i = 0; i < count; i++) {
    const g = generateOnce(cfg, cfg.seed + i * 7777);
    const e = evaluate(g);
    if (e.depth < 0) continue;
    const score = e.depth + 30 * (1 - e.freeRatio) + 15 * e.fill + g.arrows.length * 0.02 - 25 * (e.dirBias - 0.25);
    if (!best || score > best.score) best = { g, score, e };
  }
  best.g.stats = best.e;
  return best.g;
}

function generateOnce(cfg, seed) {
  // 作り方:①面を向きのばらばらな矢印で隙間なく埋める → ②外す順に試し、
  // 詰まったら詰まっている矢印の向きを逆にして先へ進める → ③それでも残る隙間は、
  // 解ける順番を崩さない矢印の尾を伸ばして埋める。最後に評価して解けるものだけ使う。
  const rng = mulberry32(seed);
  const S = new Surface(cfg.boxes);
  const N = S.cells.length;

  // 青い角(ここだけ面をまたいで回り込める)
  const edgesMark = new Map();
  const convexLines = [];
  for (const [k, l] of S.lines) if (l.kind === 'convex') convexLines.push(k);
  shuffle(convexLines, rng);
  convexLines.slice(0, cfg.blue).forEach((k) => S.lines.get(k).keys.forEach((e) => edgesMark.set(e, 'blue')));
  const canCross = (s) => s.kind === 'flat' || (s.kind === 'convex' && edgesMark.get(s.edge) === 'blue');
  const stepTo = (a, d) => { const c = S.cells[a]; const s = S.step(c.p, c.n, d); return canCross(s) ? { id: S.cellId(s.p, s.n), dir: s.dir } : null; };
  // 頭 h の手前が q のとき、頭の向き(q から h へ進む向き)
  const headDir = (h, q) => {
    for (const d of S.tangentDirs(S.cells[h].n)) { const t = stepTo(h, d); if (t && t.id === q) return neg(d); }
    return -1;
  };
  const empty = new Int32Array(N).fill(-1);

  const occ = new Int32Array(N).fill(-1);
  let arrows = [];
  const add = (cells, dir, extra = {}) => {
    const a = { id: arrows.length, cells, dir, ...extra };
    cells.forEach((c) => (occ[c] = a.id));
    arrows.push(a);
    return a;
  };

  // ① 鍵の線:長くまっすぐな線 R と、左右両側から R を向いて挟む短い矢印(扇)
  const stepFlat = (c, d) => { const q = S.cells[c]; const s = S.step(q.p, q.n, d); return s.kind === 'flat' ? S.cellId(s.p, s.n) : -1; };
  const want = Math.max(4, Math.round(cfg.maxLen * 1.6));
  for (let k = 0; k < (cfg.keys || 0); k++) {
    let best = null;
    for (let t = 0; t < 160; t++) {
      const c0 = Math.floor(rng() * N);
      if (occ[c0] >= 0) continue;
      const C = S.cells[c0];
      const d = S.tangentDirs(C.n)[Math.floor(rng() * 4)];
      const R = [c0];
      while (R.length < want) { const nx = stepFlat(R[R.length - 1], d); if (nx < 0 || occ[nx] >= 0) break; R.push(nx); }
      if (R.length < 4 || !trace(S, R[R.length - 1], d, edgesMark, empty, new Set(R)).ok) continue;
      const sides = S.tangentDirs(C.n).filter((x) => axisOf(x) !== axisOf(d));
      const fan = [], used = new Set(R);
      R.forEach((r, i) => {
        const order = (i + t) % 2 ? sides : [sides[1], sides[0]];
        for (const sd of order) {
          const h = stepFlat(r, sd); if (h < 0 || occ[h] >= 0 || used.has(h)) continue;
          const t1 = stepFlat(h, sd); if (t1 < 0 || occ[t1] >= 0 || used.has(t1)) continue;
          const t2 = stepFlat(t1, sd);
          const body = (t2 >= 0 && occ[t2] < 0 && !used.has(t2) && rng() < 0.5) ? [t2, t1, h] : [t1, h];
          body.forEach((x) => used.add(x));
          fan.push({ cells: body, dir: neg(sd) });
          break;
        }
      });
      const val = fan.length + (new Set(fan.map((f) => f.dir)).size === 2 ? 2 : 0);
      if (fan.length >= 3 && (!best || val > best.val)) best = { R, d, fan, val };
    }
    if (!best) continue;
    best.fan.forEach((f) => add(f.cells, f.dir, { fan: true }));
    add(best.R, best.d, { key: true });
  }

  // ② 残りを、くねった矢印で埋める。向きは自由(頭の向き=最後に進んだ向き)。
  const order = shuffle([...Array(N).keys()], rng);
  for (const st of order) {
    if (occ[st] >= 0) continue;
    const target = cfg.minLen + Math.floor(rng() * (cfg.maxLen - cfg.minLen + 1));
    const cells = [st];
    let dir = -1;
    const inPath = new Set(cells);
    while (cells.length < target) {
      const cur = cells[cells.length - 1];
      let opts = shuffle(S.tangentDirs(S.cells[cur].n).slice(), rng);
      if (dir >= 0) {
        opts = opts.filter((x) => x !== neg(dir));
        if (rng() < cfg.straight && opts.includes(dir)) { opts.splice(opts.indexOf(dir), 1); opts.unshift(dir); }
      }
      let moved = false;
      for (const od of opts) {
        const t = stepTo(cur, od);
        if (!t || t.id < 0 || occ[t.id] >= 0 || inPath.has(t.id)) continue;
        cells.push(t.id); inPath.add(t.id); dir = t.dir; moved = true; break;
      }
      if (!moved) break;
    }
    if (cells.length < cfg.minLen) continue;
    // 易しい段では、一部の矢印を近い縁の方へ向ける
    let c2 = cells, d2 = dir;
    if (rng() < cfg.easy) {
      const rv = cells.slice().reverse();
      const rd = headDir(rv[rv.length - 1], rv[rv.length - 2]);
      const a1 = trace(S, cells[cells.length - 1], dir, edgesMark, empty, new Set(cells));
      const a2 = rd >= 0 ? trace(S, rv[rv.length - 1], rd, edgesMark, empty, new Set(rv)) : { ok: false };
      const len1 = a1.ok ? a1.steps.length : 1e9, len2 = a2.ok ? a2.steps.length : 1e9;
      if (len2 < len1) { c2 = rv; d2 = rd; }
    }
    add(c2, d2);
  }
  // 1マスだけ残った隙間は、隣の矢印の尾につなぐ
  for (let i = 0; i < N; i++) {
    if (occ[i] >= 0) continue;
    for (const d of shuffle(S.tangentDirs(S.cells[i].n).slice(), rng)) {
      const t = stepTo(i, d);
      if (!t || t.id < 0 || occ[t.id] < 0) continue;
      const a = arrows[occ[t.id]];
      if (a.cells[0] !== t.id || a.cells.length >= cfg.maxLen * 2) continue;
      a.cells.unshift(i); occ[i] = a.id; break;
    }
  }

  // ③ 外す順に試す。全員詰まったら、詰まった矢印のどれかを逆向きにして先へ進める。
  const reverseOf = (a) => {
    if (a.cells.length < 2) return null;
    const rv = a.cells.slice().reverse();
    const rd = headDir(rv[rv.length - 1], rv[rv.length - 2]);
    return rd < 0 ? null : { cells: rv, dir: rd };
  };
  const exits = (a) => trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells));
  const left = new Set(arrows.map((a) => a.id));
  const ord = new Int32Array(arrows.length).fill(-1);
  const laneMinOrd = new Int32Array(N).fill(1 << 30);   // そのマスを出口に使う矢印のうち最も早く外すものの順番
  let seq = 0;
  for (let guard = 0; left.size && guard < arrows.length * 4; guard++) {
    const free = [];
    for (const id of left) { const tr = exits(arrows[id]); if (tr.ok) free.push([id, tr]); }
    if (free.length) {
      for (const [id, tr] of free) {
        ord[id] = seq++;
        tr.steps.forEach((st) => { if (laneMinOrd[st.id] > ord[id]) laneMinOrd[st.id] = ord[id]; });
      }
      for (const [id] of free) { arrows[id].cells.forEach((c) => (occ[c] = -1)); left.delete(id); }
      continue;
    }
    // 詰まった:逆向きにすると出られる矢印を探す(鍵と扇は最後まで触らない)
    const cand = shuffle([...left], rng).sort((x, y) => (arrows[x].key || arrows[x].fan ? 1 : 0) - (arrows[y].key || arrows[y].fan ? 1 : 0));
    let fixed = false;
    for (const id of cand) {
      const a = arrows[id], r = reverseOf(a);
      if (!r) continue;
      const tr = trace(S, r.cells[r.cells.length - 1], r.dir, edgesMark, occ, new Set(r.cells));
      if (tr.ok) { a.cells = r.cells; a.dir = r.dir; fixed = true; break; }
    }
    if (fixed) continue;
    // どれも逆にしても出られない:いちばん多くの矢印をふさいでいる矢印を消す
    const cnt = new Map();
    for (const id of left) { const tr = exits(arrows[id]); if (tr.blockedBy !== undefined) cnt.set(tr.blockedBy, (cnt.get(tr.blockedBy) || 0) + 1); }
    let victim = [...left][0], bc = -1;
    for (const [id, c] of cnt) if (c > bc) { bc = c; victim = id; }
    arrows[victim].cells.forEach((c) => (occ[c] = -1));
    arrows[victim].dead = true;
    left.delete(victim);
  }
  // 解けなかった分は外す
  for (const id of left) { arrows[id].dead = true; arrows[id].cells.forEach((c) => (occ[c] = -1)); }

  // 盤面を組み直す(occ を作り直し、番号を振り直す)
  const keep = arrows.filter((a) => !a.dead);
  const oldOrd = keep.map((a) => ord[a.id]);
  occ.fill(-1);
  arrows = keep.map((a, i) => { const b = { id: i, cells: a.cells, dir: a.dir }; if (a.key) b.key = true; b.cells.forEach((c) => (occ[c] = i)); return b; });

  // ④ 隙間を尾で埋める:そのマスを出口に使う矢印がすべて「自分より後に外す」ときだけ伸ばせる
  for (let changed = true, round = 0; changed && round < 60; round++) {
    changed = false;
    for (const i of shuffle([...arrows.keys()], rng)) {
      const a = arrows[i];
      if (a.cells.length >= cfg.maxLen * 3) continue;
      for (const d of shuffle(S.tangentDirs(S.cells[a.cells[0]].n).slice(), rng)) {
        const t = stepTo(a.cells[0], d);
        if (!t || t.id < 0 || occ[t.id] >= 0 || laneMinOrd[t.id] <= oldOrd[i]) continue;
        a.cells.unshift(t.id); occ[t.id] = i; changed = true; break;
      }
    }
  }
  return { S, arrows, edgesMark, cfg };
}
