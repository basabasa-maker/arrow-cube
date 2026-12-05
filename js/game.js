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
    // 曲がり角マス:飛ぶ道がそのマスの矢印の向きへ曲がる
    if (S.turn) { const tv = S.turn.get(id); if (tv !== undefined) d = tv; }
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
// minLen〜maxLen:ふつうの線の長さ。spine:[本数, 最短, 最長] 背骨の線(面をまたぐ長い線。外すと周りが一気に開く)。
// ice:数字の氷の数(数字の本数だけほかを外すと動ける)。turn:曲がり角マスの数(飛ぶ道がそこで曲がる)。
// straight:線がまっすぐ伸びやすい度合い。blue:出っ張った角のうち青い角(面をまたいで回り込める)にする割合。
export const MAX_LEVEL = 30;
const TIERS = [
  { name: '立方体',     shapes: ['cube:5', 'cube:5', 'cube:6'],      minLen: 4, maxLen: 9,  spine: [1, 12, 18], straight: 0.55, blue: 0.3,  ice: 0, turn: 0, lives: 2 },
  { name: '立方体',     shapes: ['cube:6', 'box:7,6,6', 'cube:7'],  minLen: 5, maxLen: 11, spine: [2, 14, 22], straight: 0.5,  blue: 0.35, ice: 1, turn: 0, lives: 2 },
  { name: '直方体',     shapes: ['box:8,7,7', 'cube:8', 'box:9,7,8'], minLen: 5, maxLen: 12, spine: [2, 18, 28], straight: 0.5, blue: 0.4, ice: 2, turn: 0, lives: 3 },
  { name: '組み立て形', shapes: ['L', 'T', 'U'], u: 6,               minLen: 6, maxLen: 13, spine: [3, 18, 30], straight: 0.45, blue: 0.35, ice: 2, turn: 2, lives: 3 },
  { name: '組み立て形', shapes: ['stairs', 'L3', 'plus'], u: 6,      minLen: 6, maxLen: 14, spine: [3, 20, 34], straight: 0.45, blue: 0.4,  ice: 3, turn: 3, lives: 3 },
  { name: '組み立て形', shapes: ['tower', 'bridge', 'corner'], u: 6, minLen: 6, maxLen: 15, spine: [4, 22, 38], straight: 0.4,  blue: 0.4,  ice: 3, turn: 4, lives: 4 },
  { name: '組み立て形', shapes: ['stairs', 'plus', 'U'], u: 7,       minLen: 7, maxLen: 16, spine: [4, 26, 42], straight: 0.4,  blue: 0.4,  ice: 4, turn: 5, lives: 4 },
  { name: '組み立て形', shapes: ['bridge', 'corner', 'tower'], u: 7, minLen: 7, maxLen: 17, spine: [5, 28, 46], straight: 0.35, blue: 0.45, ice: 5, turn: 6, lives: 5 },
  { name: '組み立て形', shapes: ['zig', 'stairs', 'bridge'], u: 8,   minLen: 8, maxLen: 18, spine: [5, 32, 50], straight: 0.35, blue: 0.45, ice: 5, turn: 6, lives: 5 },
];
// 集大成の面
const FINALS = {
  10: { name: '集大成', label: '難関',     shape: 'cube:10',      minLen: 6, maxLen: 14, spine: [4, 24, 40], straight: 0.45, blue: 0.45, ice: 3, turn: 0, lives: 3 },
  20: { name: '集大成', label: '超難関',   shape: 'corner', u: 7, minLen: 7, maxLen: 17, spine: [6, 30, 48], straight: 0.4,  blue: 0.45, ice: 4, turn: 6, lives: 4 },
  30: { name: '集大成', label: '超絶難関', shape: 'corner', u: 8, minLen: 8, maxLen: 18, spine: [7, 36, 50], straight: 0.35, blue: 0.5,  ice: 6, turn: 8, lives: 5 },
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
    maxLen: t.maxLen, minLen: t.minLen, shortLane: t.shortLane ?? 0.85, straight: t.straight, spine: t.spine, ice: t.ice, turn: t.turn,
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
  assignIce(best.g, cfg.ice || 0, mulberry32(cfg.seed ^ 0x51ce));
  best.g.stats = best.e;
  return best.g;
}

// 数字の氷:最初から外せる線のいくつかを凍らせる。「ほかの線を N 本外すまで動かない」。
// N は「凍った線を使わずに外せる本数」以下に決めるので、必ず解ける。
function assignIce(g, count, rng) {
  if (!count) return;
  const { S, arrows, edgesMark } = g;
  const occ = new Int32Array(S.cells.length).fill(-1);
  arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));
  const exits = (a) => trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells)).ok;
  // 候補:最初から外せる線のうち、ほかの線の道を多くふさいでいる線(=早く外したい線を止める)
  const blockCnt = new Map();
  for (const a of arrows) {
    const tr = trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells));
    if (tr.blockedBy !== undefined) blockCnt.set(tr.blockedBy, (blockCnt.get(tr.blockedBy) || 0) + 1);
  }
  const cand = shuffle(arrows.filter(exits), rng)
    .sort((x, y) => (blockCnt.get(y.id) || 0) - (blockCnt.get(x.id) || 0) || y.cells.length - x.cells.length)
    .slice(0, count);
  const ice = new Set(cand.map((a) => a.id));
  const left = new Set(arrows.map((a) => a.id));
  let removed = 0;
  for (let guard = 0; left.size && guard < arrows.length * 3; guard++) {
    const free = [...left].filter((id) => (!ice.has(id) || arrows[id].ice <= removed) && exits(arrows[id]));
    if (free.length) {
      free.forEach((id) => { arrows[id].cells.forEach((c) => (occ[c] = -1)); left.delete(id); });
      removed += free.length;
      continue;
    }
    // 詰まった:まだ数字の決まっていない氷のうち1本を、今の本数で解ける数字にする
    const next = [...left].find((id) => ice.has(id) && arrows[id].ice === undefined);
    if (next === undefined) break;
    // 数字は「今の本数」以下ならどれでも解ける。大きすぎると放っておけば済むので、上限を設けて散らす
    const hi = Math.min(removed, 25), lo = Math.max(3, Math.ceil(hi * 0.5));
    arrows[next].ice = hi < 3 ? removed : lo + Math.floor(rng() * (hi - lo + 1));
  }
  // 数字が小さすぎる(2以下)氷は意味がないので外す
  for (const a of arrows) if (a.ice !== undefined && a.ice < 3) delete a.ice;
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
  convexLines.slice(0, Math.round(cfg.blue * convexLines.length)).forEach((k) => S.lines.get(k).keys.forEach((e) => edgesMark.set(e, 'blue')));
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

  const adjacent = (x, y) => { for (const d of S.tangentDirs(S.cells[x].n)) { const t = stepTo(x, d); if (t && t.id === y) return true; } return false; };
  const freeNb = (x) => { let k = 0; for (const d of S.tangentDirs(S.cells[x].n)) { const t = stepTo(x, d); if (t && t.id >= 0 && occ[t.id] === -1 && !ban[t.id]) k++; } return k; };
  const pickLen = () => cfg.minLen + Math.floor(Math.pow(rng(), 0.7) * (cfg.maxLen - cfg.minLen + 1));

  // ⓪ 曲がり角マス:矢印を置かないマス。飛ぶ道がここで曲がる。互いに離して置く。
  const ban = new Uint8Array(N);
  S.turn = new Map();
  for (let k = 0, t = 0; k < (cfg.turn || 0) && t < 400; t++) {
    const c = Math.floor(rng() * N);
    const C = S.cells[c];
    // ほかの曲がり角マスと同じ面の同じ列・行に置かない(道が行き来して回り続けないように)
    let clash = false;
    for (const [o] of S.turn) {
      const O = S.cells[o];
      if (O.n !== C.n) continue;
      const same = [0, 1, 2].filter((ax) => O.p[ax] === C.p[ax]).length;
      if (same >= 2) { clash = true; break; }
    }
    if (clash) continue;
    const d = S.tangentDirs(C.n)[Math.floor(rng() * 4)];
    // そのマスから曲がった先が、空の盤面で外へ抜けられること
    if (!trace(S, c, d, edgesMark, empty, new Set([c])).ok) continue;
    S.turn.set(c, d); ban[c] = 1; k++;
  }

  // ① 背骨の線:面をまたいで長くくねる線を先に置く。分けたり消したりしない。
  //    体が多くの線の飛ぶ道を横切るので、外すと周りが一気に開く(鍵の役)。
  const [spN, spMin, spMax] = cfg.spine || [0, 0, 0];
  for (let k = 0; k < spN; k++) {
    let best = null;
    for (let t = 0; t < 12; t++) {
      const free = []; for (let i = 0; i < N; i++) if (occ[i] < 0 && !ban[i]) free.push(i);
      const st = free[Math.floor(rng() * free.length)];
      const target = spMin + Math.floor(rng() * (spMax - spMin + 1));
      const cells = [st]; const inPath = new Set(cells); let dir = -1;
      while (cells.length < target) {
        const cur = cells[cells.length - 1];
        const moves = [];
        for (const od of S.tangentDirs(S.cells[cur].n)) {
          if (dir >= 0 && od === neg(dir)) continue;
          const tt = stepTo(cur, od);
          if (!tt || tt.id < 0 || occ[tt.id] >= 0 || ban[tt.id] || inPath.has(tt.id)) continue;
          moves.push({ id: tt.id, dir: tt.dir, od });
        }
        if (!moves.length) break;
        const straight = moves.find((x) => x.od === dir);
        const wrap = moves.find((x) => S.cells[x.id].n !== S.cells[cur].n);
        let m;
        if (wrap && rng() < 0.6) m = wrap;
        else if (straight && rng() < 0.7) m = straight;
        else m = moves[Math.floor(rng() * moves.length)];
        cells.push(m.id); inPath.add(m.id); dir = m.dir;
      }
      for (const cs of [cells, cells.slice().reverse()]) {
        if (cs.length < spMin) continue;
        const d = headDir(cs[cs.length - 1], cs[cs.length - 2]);
        if (d < 0) continue;
        const tr = trace(S, cs[cs.length - 1], d, edgesMark, empty, new Set(cs));
        if (!tr.ok) continue;
        const faces = new Set(cs.map((c) => faceOf(S.cells[c]))).size;
        const sc = cs.length + 6 * faces - tr.steps.length + rng();
        if (!best || sc > best.sc) best = { cells: cs, dir: d, sc };
      }
    }
    if (best) add(best.cells, best.dir, { key: true });
  }

  // ② 残りを、長くくねる線で埋める。行き先は「空きの少ないマス」を優先し、隙間を残さないようにする
  const order = shuffle([...Array(N).keys()], rng).sort((x, y) => freeNb(x) - freeNb(y));
  for (const st of order) {
    if (occ[st] >= 0 || ban[st]) continue;
    const target = pickLen();
    const cells = [st];
    occ[st] = -2;   // 仮押さえ
    let dir = -1;
    while (cells.length < target) {
      const cur = cells[cells.length - 1];
      const moves = [];
      for (const od of S.tangentDirs(S.cells[cur].n)) {
        if (dir >= 0 && od === neg(dir)) continue;
        const t = stepTo(cur, od);
        if (!t || t.id < 0 || occ[t.id] !== -1 || ban[t.id]) continue;
        moves.push({ id: t.id, dir: t.dir, od, nb: freeNb(t.id) });
      }
      if (!moves.length) break;
      let m;
      const straight = moves.find((x) => x.od === dir);
      const wrap = moves.find((x) => S.cells[x.id].n !== S.cells[cur].n);
      if (wrap && rng() < 0.75) m = wrap;            // 青い角があれば隣の面へ回り込む
      else if (straight && rng() < cfg.straight) m = straight;
      else { shuffle(moves, rng); moves.sort((x, y) => x.nb - y.nb); m = moves[0]; }
      cells.push(m.id); occ[m.id] = -2; dir = m.dir;
    }
    cells.forEach((c) => (occ[c] = -1));
    if (cells.length < 2) continue;
    // どちらの向きでも自分の体や壁にぶつかって出られない線は作らない:出られる長さまで端を削る
    const ok = (cs) => {
      if (cs.length < 2) return null;
      const d = headDir(cs[cs.length - 1], cs[cs.length - 2]);
      return d >= 0 && trace(S, cs[cs.length - 1], d, edgesMark, empty, new Set(cs)).ok ? d : null;
    };
    let fit = null;
    for (let cut = 0; cut <= cells.length - 2 && !fit; cut++) {
      const A = cells.slice(0, cells.length - cut), B = cells.slice(cut).reverse();
      const da = ok(A), db = ok(B);
      const opts = [];
      const laneLen = (cs, d) => trace(S, cs[cs.length - 1], d, edgesMark, empty, new Set(cs)).steps.length;
      if (da !== null) opts.push([A, da, laneLen(A, da)]);
      if (db !== null) opts.push([B, db, laneLen(B, db)]);
      // 飛ぶ道の短い方の端を頭にする(長い体でほかの線をふさぎ、自分は抜け道の近くにいる)
      if (opts.length === 2 && rng() < cfg.shortLane) opts.sort((x, y) => x[2] - y[2]);
      else shuffle(opts, rng);
      if (opts.length) fit = opts[0];
    }
    if (!fit) continue;
    add(fit[0], fit[1]);
  }

  // ②' 短い線と1マスの隙間を、隣の線の端につないで長くする
  const isShort = (a) => a.cells.length < cfg.minLen;
  const cap = cfg.maxLen + cfg.minLen;
  for (let pass = 0; pass < 6; pass++) {
    // 1マスの隙間も「長さ1の線」として扱う
    for (let i = 0; i < N; i++) if (occ[i] < 0 && !ban[i]) add([i], -1, { single: true });
    let merged = false;
    for (const a of shuffle(arrows.slice(), rng)) {
      if (a.gone || !isShort(a) || a.key || a.fan) continue;
      let done = false;
      for (const end of [a.cells[a.cells.length - 1], a.cells[0]]) {
        for (const d of S.tangentDirs(S.cells[end].n)) {
          const t = stepTo(end, d);
          if (!t || t.id < 0 || occ[t.id] < 0) continue;
          const b = arrows[occ[t.id]];
          if (b === a || b.gone || b.cells.length + a.cells.length > cap) continue;
          const A = end === a.cells[a.cells.length - 1] ? a.cells : a.cells.slice().reverse();   // A の最後が end
          let cells = null;
          if (t.id === b.cells[0]) cells = A.concat(b.cells);                       // a → b の尾(b の頭はそのまま)
          else if (!b.key && !b.fan && t.id === b.cells[b.cells.length - 1]) cells = A.concat(b.cells.slice().reverse());
          if (!cells) continue;
          const nd = headDir(cells[cells.length - 1], cells[cells.length - 2]);
          if (nd < 0) continue;
          a.gone = true;
          b.cells = cells; b.dir = nd; b.single = false;
          cells.forEach((c) => (occ[c] = b.id));
          done = merged = true; break;
        }
        if (done) break;
      }
    }
    // 残った1マスは空きに戻す
    for (const a of arrows) if (!a.gone && a.single) { a.gone = true; a.cells.forEach((c) => { if (occ[c] === a.id) occ[c] = -1; }); }
    arrows = arrows.filter((a) => !a.gone);
    occ.fill(-1);
    arrows.forEach((a, i) => { a.id = i; a.cells.forEach((c) => (occ[c] = i)); });
    if (!merged) break;
  }

  // ③ 外す順に試す。全員詰まったら、詰まった矢印のどれかを逆向きにして先へ進める。
  const reverseOf = (a) => {
    if (a.cells.length < 2) return null;
    const rv = a.cells.slice().reverse();
    const rd = headDir(rv[rv.length - 1], rv[rv.length - 2]);
    return rd < 0 ? null : { cells: rv, dir: rd };
  };
  const exits = (a) => trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells));
  const dbg = { n: arrows.length, rev: 0, del: 0, delCells: 0, split: 0, trim: 0 };
  const left = new Set(arrows.map((a) => a.id));
  const ord = new Int32Array(arrows.length * 4 + 8).fill(-1);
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
      if (tr.ok) { a.cells = r.cells; a.dir = r.dir; fixed = true; dbg.rev++; break; }
    }
    if (fixed) continue;
    // 道をふさいでいる線の「尾の先」なら、そこまで尾を削る(長い線は長いまま。削った所は後で埋める)
    let best = null;
    for (const id of left) {
      const a = arrows[id];
      for (const cand of [a, reverseOf(a) && { ...reverseOf(a), id }]) {
        if (!cand) continue;
        const tr = trace(S, cand.cells[cand.cells.length - 1], cand.dir, edgesMark, occ, new Set(cand.cells));
        if (tr.blockedBy === undefined) continue;
        const b = arrows[tr.blockedBy];
        const k = b.cells.indexOf(tr.blockedAt);
        const cut = k + 1;
        if (cut > 4 || b.cells.length - cut < Math.max(3, cfg.minLen - 2) || b.key) continue;
        // 削った後、この線がほかにふさがれず出られるか
        b.cells.slice(0, cut).forEach((c) => (occ[c] = -1));
        const tr2 = trace(S, cand.cells[cand.cells.length - 1], cand.dir, edgesMark, occ, new Set(cand.cells));
        b.cells.slice(0, cut).forEach((c) => (occ[c] = b.id));
        const sc = (tr2.ok ? 10 : 0) - cut;
        if (!best || sc > best.sc) best = { sc, a, cand, b, cut };
      }
    }
    if (best && best.sc > 0) {
      best.b.cells.slice(0, best.cut).forEach((c) => (occ[c] = -1));
      best.b.cells = best.b.cells.slice(best.cut);
      if (best.cand !== best.a) { best.a.cells = best.cand.cells; best.a.dir = best.cand.dir; }
      dbg.trim++;
      continue;
    }
    // どれも逆にしても出られない:いちばん多くの矢印をふさいでいる矢印を消す
    const cnt = new Map();
    for (const id of left) { const tr = exits(arrows[id]); if (tr.blockedBy !== undefined) cnt.set(tr.blockedBy, (cnt.get(tr.blockedBy) || 0) + 1); }
    let victim = -1, bc = -1;
    for (const [id, c] of cnt) if (!arrows[id].key && c > bc) { bc = c; victim = id; }
    if (victim < 0) victim = [...left].find((id) => !arrows[id].key) ?? [...left][0];
    const V = arrows[victim];
    if (V.cells.length >= 6 && !V.key) {
      // 真ん中あたりで2本に分ける(隙間を作らない)。それぞれ出られる向きがあればそちらへ向ける
      const k = Math.floor(V.cells.length / 2) + Math.floor(rng() * 3) - 1;
      const parts = [V.cells.slice(0, k), V.cells.slice(k)];
      const made = parts.map((cells) => {
        const f = { cells, dir: headDir(cells[cells.length - 1], cells[cells.length - 2]) };
        const r = reverseOf(f);
        const sets = new Set(cells);
        if (r && trace(S, r.cells[r.cells.length - 1], r.dir, edgesMark, occ, sets).ok) return r;
        return f;
      });
      V.cells = made[0].cells; V.dir = made[0].dir;
      const nb = { id: arrows.length, cells: made[1].cells, dir: made[1].dir };
      arrows.push(nb); left.add(nb.id);
      nb.cells.forEach((c) => (occ[c] = nb.id));
      dbg.split++;
      continue;
    }
    arrows[victim].cells.forEach((c) => (occ[c] = -1));
    arrows[victim].dead = true; dbg.del++; dbg.delCells += arrows[victim].cells.length;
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
      if (a.cells.length >= cfg.maxLen + 2 * cfg.minLen) continue;
      for (const d of shuffle(S.tangentDirs(S.cells[a.cells[0]].n).slice(), rng)) {
        const t = stepTo(a.cells[0], d);
        if (!t || t.id < 0 || occ[t.id] >= 0 || ban[t.id] || laneMinOrd[t.id] <= oldOrd[i]) continue;
        a.cells.unshift(t.id); occ[t.id] = i; changed = true; break;
      }
    }
  }
  return { S, arrows, edgesMark, cfg, dbg };
}

