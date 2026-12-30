// 盤面の論理(描画なし)
// 立体は「小さな立方体(ボクセル)」の集まり。表面の1マス = ボクセルの露出した1面。
// 方向番号: 0:+x 1:-x 2:+y 3:-y 4:+z 5:-z

import { ART } from './shapes.js';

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
export function trace(S, head, dir, edgesMark, occ, selfSet, ignoreId = -1, passable = null) {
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
    if (occ[id] >= 0 && occ[id] !== ignoreId && !(passable && passable(occ[id]))) return { ok: false, steps, blockedBy: occ[id], blockedAt: id };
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
  // ここから31以降:面の多い形(へこみ・穴・張り出し・柱)
  arch:   [[0,0,0],[0,1,0],[0,2,0],[1,2,0],[2,2,0],[2,1,0],[2,0,0]],
  H:      [[0,0,0],[0,1,0],[0,2,0],[1,1,0],[2,0,0],[2,1,0],[2,2,0]],
  spiral: [[0,0,0],[1,0,0],[2,0,0],[2,0,1],[2,0,2],[2,1,2],[2,2,2]],
  ring:   [[0,0,0],[1,0,0],[2,0,0],[0,1,0],[2,1,0],[0,2,0],[1,2,0],[2,2,0]],
  cross3: [[1,1,1],[0,1,1],[2,1,1],[1,0,1],[1,2,1],[1,1,0],[1,1,2]],
  steps3: [[0,0,0],[1,0,0],[2,0,0],[0,1,0],[1,1,0],[0,2,0],[0,0,1],[1,0,1],[0,1,1],[0,0,2]],
  pyramid:[[0,0,0],[1,0,0],[2,0,0],[0,0,1],[1,0,1],[2,0,1],[0,0,2],[1,0,2],[2,0,2],[1,1,1],[1,2,1]],
  gate:   [[0,0,0],[0,1,0],[0,2,0],[1,2,0],[2,2,0],[2,1,0],[2,0,0],[1,2,1],[1,2,2]],
  star:   [[1,1,1],[0,1,1],[2,1,1],[1,0,1],[1,2,1],[1,1,0],[1,1,2],[0,0,1],[2,2,1],[0,2,1],[2,0,1]],
  knot:   [[0,0,0],[1,0,0],[1,1,0],[1,1,1],[2,1,1],[2,2,1],[2,2,2],[0,0,1],[0,0,2],[1,0,2]],
  table:  [[0,0,0],[2,0,0],[0,0,2],[2,0,2],[0,1,0],[1,1,0],[2,1,0],[0,1,1],[1,1,1],[2,1,1],[0,1,2],[1,1,2],[2,1,2]],
  ringv:  [[0,0,0],[1,0,0],[2,0,0],[0,1,0],[2,1,0],[0,2,0],[1,2,0],[2,2,0],[1,0,1],[1,0,2],[1,1,2],[1,2,2]],
  // 立方体の枠(辺だけの立方体)
  frame:  (() => { const r = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) if ([i, j, k].filter((v) => v === 1).length <= 1) r.push([i, j, k]); return r; })(),
};
// 難易度は3レベルごとに1段上がる。10・20・30はそれまでの要素を全部入れた集大成の面。
//  1〜3 段1 / 4〜6 段2 / 7〜9 段3 / 10 集大成(難関)
// 11〜13 段4 / 14〜16 段5 / 17〜19 段6 / 20 集大成(超難関)
// 21〜23 段7 / 24〜26 段8 / 27〜29 段9 / 30 集大成(超絶難関)
// 31〜39 段10〜12 / 40 集大成(鬼難関) / 41〜49 段13〜15 / 50 集大成(極難関) / 51〜59 段16〜18 / 60 集大成(神難関)
// 31以降は面の多い形(アーチ・穴あき・十字・枠など)。へこんだ角と穴で、面ごとに出口が変わる。
// minLen〜maxLen:ふつうの線の長さ。spine:[本数, 最短, 最長] 背骨の線(面をまたぐ長い線。外すと周りが一気に開く)。
// ice:数字の氷の数(数字の本数だけほかを外すと動ける)。turn:曲がり角マスの数(飛ぶ道がそこで曲がる)。
// straight:線がまっすぐ伸びやすい度合い。blue:出っ張った角のうち青い角(面をまたいで回り込める)にする割合。
export const MAX_LEVEL = 100;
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
  { name: '多面体',     shapes: ['arch', 'H', 'spiral'], u: 7,       minLen: 8, maxLen: 18, spine: [5, 32, 50], straight: 0.35, blue: 0.45, ice: 5, turn: 6,  lives: 5 },
  { name: '多面体',     shapes: ['cross3', 'ring', 'steps3'], us: [7, 7, 6], minLen: 8, maxLen: 19, spine: [6, 34, 50], straight: 0.35, blue: 0.5,  ice: 6, turn: 7,  lives: 5 },
  { name: '多面体',     shapes: ['pyramid', 'gate', 'star'], u: 6,   minLen: 8, maxLen: 20, spine: [6, 36, 52], straight: 0.3,  blue: 0.5,  ice: 6, turn: 8,  lives: 5 },
  { name: '多面体',     shapes: ['table', 'ringv', 'steps3'], us: [6, 6, 7], minLen: 9, maxLen: 20, spine: [6, 36, 54], straight: 0.3, blue: 0.5, ice: 7, turn: 8, lives: 5 },
  { name: '多面体',     shapes: ['gate', 'pyramid', 'star'], u: 7,     minLen: 9, maxLen: 21, spine: [7, 38, 55], straight: 0.3,  blue: 0.55, ice: 7, turn: 9,  lives: 5 },
  { name: '多面体',     shapes: ['knot', 'frame', 'cross3'], us: [7, 5, 8], minLen: 9, maxLen: 22, spine: [7, 40, 56], straight: 0.3,  blue: 0.55, ice: 8, turn: 10, lives: 6 },
  { name: '多面体',     shapes: ['table', 'ring', 'knot'], us: [7, 8, 7], minLen: 10, maxLen: 22, spine: [8, 40, 58], straight: 0.3, blue: 0.55, ice: 8, turn: 10, lives: 6 },
  { name: '多面体',     shapes: ['ringv', 'star', 'spiral'], us: [7, 7, 8], minLen: 10, maxLen: 23, spine: [8, 42, 60], straight: 0.3, blue: 0.6, ice: 9, turn: 11, lives: 6 },
  { name: '多面体',     shapes: ['gate', 'knot', 'table'], us: [8, 8, 7], minLen: 10, maxLen: 24, spine: [9, 44, 60], straight: 0.3, blue: 0.6, ice: 10, turn: 12, lives: 6 },
];
// 集大成の面
const FINALS = {
  10: { name: '集大成', label: '難関',     shape: 'cube:10',      minLen: 6, maxLen: 14, spine: [4, 24, 40], straight: 0.45, blue: 0.45, ice: 3, turn: 0, lives: 3 },
  20: { name: '集大成', label: '超難関',   shape: 'corner', u: 7, minLen: 7, maxLen: 17, spine: [6, 30, 48], straight: 0.4,  blue: 0.45, ice: 4, turn: 6, lives: 4 },
  30: { name: '集大成', label: '超絶難関', shape: 'corner', u: 8, minLen: 8, maxLen: 18, spine: [7, 36, 50], straight: 0.35, blue: 0.5,  ice: 6, turn: 8, lives: 5 },
  40: { name: '集大成', label: '鬼難関',   shape: 'knot',   u: 6, minLen: 9, maxLen: 20, spine: [7, 38, 52], straight: 0.3,  blue: 0.5,  ice: 7, turn: 8, lives: 5 },
  50: { name: '集大成', label: '極難関',   shape: 'ringv',  u: 7, minLen: 10, maxLen: 22, spine: [8, 40, 58], straight: 0.3, blue: 0.55, ice: 8, turn: 10, lives: 6 },
  60: { name: '集大成', label: '神難関',   shape: 'frame',  u: 6, minLen: 10, maxLen: 24, spine: [10, 46, 60], straight: 0.3, blue: 0.6, ice: 10, turn: 12, lives: 6 },
};

// 61〜100:1レベルごとに違う立体(js/shapes.js)。だんだん大きく、線も長く、仕掛けも多くなる。
// 70・80・90・100 は集大成。
const ART_FINALS = { 70: '魔難関', 80: '天難関', 90: '最終難関', 100: '究極難関' };
function artConfig(L) {
  const k = L - 61, a = ART[k], fin = ART_FINALS[L];
  const t = {
    name: a.name, label: fin || '', lives: 6, blue: a.blue ?? Math.min(0.66, 0.6 + k * 0.002),
    minLen: 6, maxLen: 24 + Math.floor(k / 5),
    spine: [9 + Math.floor(k / 4) + (fin ? 2 : 0), 44 + Math.floor(k / 2), 60 + k],
    straight: 0.3, ice: 10 + Math.floor(k / 3) + (fin ? 2 : 0), turn: 12 + Math.floor(k / 2.5) + (fin ? 2 : 0),
  };
  const tierIndex = fin ? L / 10 * 3 : 18 + Math.floor((k - Math.floor(k / 10)) / 3);
  return {
    level: L, tier: tierIndex + 1, boxes: a.boxes.map(([x, y, z, w, h, d]) => [x * a.u, y * a.u, z * a.u, w * a.u, h * a.u, d * a.u]),
    blue: t.blue, lives: t.lives, label: t.label, final: !!fin,
    maxLen: t.maxLen, minLen: t.minLen, shortLane: 0.85, straight: t.straight, spine: t.spine, ice: t.ice, turn: t.turn,
    candidates: fin ? 6 : 4, reseeds: 0, seed: L * 104729 + 7, shapeName: a.name, artName: a.name, view: a.view,
  };
}

export function levelConfig(level) {
  const L = Math.max(1, Math.min(MAX_LEVEL, level));
  if (L > 60) return artConfig(L);
  let t, shape, tierIndex;
  if (FINALS[L]) { t = FINALS[L]; shape = t.shape; tierIndex = L / 10 * 3; }
  else {
    const before = Math.floor(L / 10);            // それまでに通った集大成の数
    const k = L - 1 - before;                      // 集大成を除いた通し番号(0〜26)
    tierIndex = Math.floor(k / 3);
    t = TIERS[tierIndex];
    shape = t.shapes[k % 3];
  }
  const u = t.us ? t.us[(L - 1 - Math.floor(L / 10)) % 3] : t.u;
  let boxes;
  if (shape.startsWith('cube:')) { const n = +shape.slice(5); boxes = [[0, 0, 0, n, n, n]]; }
  else if (shape.startsWith('box:')) { const [w, h, d] = shape.slice(4).split(',').map(Number); boxes = [[0, 0, 0, w, h, d]]; }
  else boxes = PATTERNS[shape].map(([i, j, k]) => [i * u, j * u, k * u, u, u, u]);
  return {
    level: L, tier: tierIndex + 1, boxes, blue: t.blue, lives: t.lives, label: t.label || '', final: !!FINALS[L],
    maxLen: t.maxLen, minLen: t.minLen, shortLane: t.shortLane ?? 0.85, straight: t.straight, spine: t.spine, ice: t.ice, turn: t.turn,
    candidates: FINALS[L] ? 10 : 3 + tierIndex, seed: L * 104729 + 7, shapeName: t.name,
  };
}

// ---------- 作っておいた盤面の読み書き ----------
// 盤面は事前に tools/build-levels.mjs で作り、levels/boards.json に入れて配る(スマホで毎回作ると重いため)。
// 線は「始点のマス番号 + 1マスごとの進む向き(数字の列)」で持つ。
const stepDir = (S, a, b) => {
  const C = S.cells[a];
  for (const d of S.tangentDirs(C.n)) { const t = S.step(C.p, C.n, d); if (S.cellId(t.p, t.n) === b) return d; }
  return -1;
};
export function encodeBoard(g) {
  const { S, arrows, edgesMark } = g;
  const lineKeys = [...S.lines.keys()];
  const blue = [];
  lineKeys.forEach((k, i) => { if (edgesMark.get(S.lines.get(k).keys[0]) === 'blue') blue.push(i); });
  return {
    n: S.cells.length,
    blue,
    turn: S.turn ? [...S.turn] : [],
    arrows: arrows.map((a) => {
      let mv = '';
      for (let i = 1; i < a.cells.length; i++) mv += stepDir(S, a.cells[i - 1], a.cells[i]);
      const r = [a.cells[0], mv, a.dir];
      if (a.ice !== undefined || a.key) r.push(a.ice ?? 0);
      if (a.key) r.push(1);
      return r;
    }),
  };
}
export function decodeBoard(cfg, data) {
  const S = new Surface(cfg.boxes);
  if (!data || data.n !== S.cells.length) return null;
  const lineKeys = [...S.lines.keys()];
  const edgesMark = new Map();
  for (const i of data.blue) S.lines.get(lineKeys[i]).keys.forEach((e) => edgesMark.set(e, 'blue'));
  S.turn = new Map(data.turn);
  const arrows = data.arrows.map(([st, mv, dir, ice, key], id) => {
    const cells = [st];
    for (const ch of mv) { const C = S.cells[cells[cells.length - 1]]; const t = S.step(C.p, C.n, +ch); cells.push(S.cellId(t.p, t.n)); }
    const a = { id, cells, dir };
    if (ice) a.ice = ice;
    if (key) a.key = true;
    return a;
  });
  if (arrows.some((a) => a.cells.some((c) => c < 0))) return null;
  return { S, arrows, edgesMark, cfg };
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
const TIMING = typeof process !== 'undefined' && process.env && process.env.GEN_TIMING;
let tMark = 0;
const tlog = (tag) => { if (!TIMING) return; const n = Date.now(); console.error(`  [${tag}] ${n - tMark}ms`); tMark = n; };
export function generate(cfg) {
  tMark = Date.now();
  const count = cfg.candidates || 4;
  const list = [];
  for (let i = 0; i < count; i++) {
    const g = generateOnce(cfg, cfg.seed + i * 7777);
    const e = evaluate(g);
    if (e.depth < 0) continue;
    const score = e.depth + 30 * (1 - e.freeRatio) + 15 * e.fill + g.arrows.length * 0.02 - (cfg.biasWeight ?? 25) * (e.dirBias - 0.25);
    list.push({ g, score, e });
    tlog('once+eval');
  }
  // 難しい順に、穴を埋めてみる。穴が残らなかった盤面を優先して採る
  list.sort((x, y) => y.score - x.score);
  let best = null, plugTries = 0, reseeds = 0;
  for (const c of list) {
    plugTries++;
    if (TIMING) console.error('  holes before plug', countHoles(c.g));
    plugHoles(c.g);
    c.holes = countHoles(c.g);
    if (TIMING) console.error('  holes after plug', c.holes, 'solves', solveCalls);
    if (!best || c.holes < best.holes) best = c;
    if (c.holes === 0) break;
    tlog('plug');
  }
  // それでも穴が残るときは、別の種で作り直して穴なしを探す(最大6回)
  // 大きな立体(61以降)は作り直しに時間がかかりすぎるので行わず、残った穴は曲がり角マスにする
  for (let i = count; best.holes > 0 && i < count + (cfg.reseeds ?? 6); i++) {
    const g = generateOnce(cfg, cfg.seed + i * 7777);
    reseeds++;
    if (evaluate(g).depth < 0) continue;
    plugHoles(g);
    const h = countHoles(g);
    if (h < best.holes) best = { g, holes: h };
  }
  tlog('reseed');
  mergeShorts(best.g); tlog('merge');
  if (cfg.turn && best.holes > 0) holesToTurns(best.g);
  tlog('h2t');
  rebalance(best.g, mulberry32(cfg.seed ^ 0xbead)); tlog('rebalance');
  best.e = evaluate(best.g);
  assignIce(best.g, cfg.ice || 0, mulberry32(cfg.seed ^ 0x51ce)); tlog('ice');
  best.g.stats = best.e;
  best.g.genInfo = { plugTries, reseeds, holes: best.holes };
  return best.g;
}

// 仕上げ:3マス以下の短い線を、端どうしが隣り合う線とつないで1本にする(解けるときだけ)
function mergeShorts(g) {
  const { S, edgesMark } = g;
  const canCross = (s) => s.kind === 'flat' || (s.kind === 'convex' && edgesMark.get(s.edge) === 'blue');
  const nbs = (c) => { const C = S.cells[c]; const r = []; for (const d of S.tangentDirs(C.n)) { const s = S.step(C.p, C.n, d); if (canCross(s)) { const id = S.cellId(s.p, s.n); if (id >= 0) r.push([id, d]); } } return r; };
  const headDirOf = (h, q) => { for (const [id, d] of nbs(h)) if (id === q) return neg(d); return -1; };
  const cap = (g.cfg.maxLen || 12) + (g.cfg.minLen || 4);
  for (let pass = 0; pass < 3; pass++) {
    let any = false;
    const owner = new Int32Array(S.cells.length).fill(-1);
    g.arrows.forEach((a, i) => a.cells.forEach((c) => (owner[c] = i)));
    for (const a of g.arrows.slice()) {
      if (a.gone || a.key || a.cells.length > 3) continue;
      let done = false;
      for (const A of [a.cells, a.cells.slice().reverse()]) {          // A の最後を相手につなぐ
        for (const [x] of nbs(A[A.length - 1])) {
          const bi = owner[x];
          if (bi < 0) continue;
          const b = g.arrows[bi];
          if (b === a || b.gone || b.cells.length + A.length > (b.key ? 60 : cap)) continue;
          const opts = [];
          if (b.cells[0] === x) opts.push(A.concat(b.cells));                                  // a → b(b の頭はそのまま)
          if (!b.key && b.cells[b.cells.length - 1] === x) opts.push(A.concat(b.cells.slice().reverse()));
          for (const cells of opts) {
            const d = headDirOf(cells[cells.length - 1], cells[cells.length - 2]);
            if (d < 0) continue;
            const save = { cells: b.cells, dir: b.dir };
            b.cells = cells; b.dir = d; a.gone = true;
            const keep = g.arrows;
            g.arrows = keep.filter((z) => !z.gone);
            const ok = solvable(g);
            g.arrows = keep;
            if (ok) { cells.forEach((c) => (owner[c] = bi)); done = any = true; break; }
            b.cells = save.cells; b.dir = save.dir; a.gone = false;
          }
          if (done) break;
        }
        if (done) break;
      }
    }
    g.arrows = g.arrows.filter((z) => !z.gone);
    g.arrows.forEach((z, i) => (z.id = i));
    if (!any) break;
  }
}

// 仕上げ:同じ面に同じ向きの矢印が固まらないようにする。
// 面ごとに最も多い向きの矢印を、逆向き(尾を頭にする)に付け替える。解けるときだけ残す。
export function faceDirCounts(g) {
  const faces = new Map();
  for (const a of g.arrows) {
    const k = faceOf(g.S.cells[a.cells[a.cells.length - 1]]);
    if (!faces.has(k)) faces.set(k, [0, 0, 0, 0, 0, 0]);
    faces.get(k)[a.dir]++;
  }
  return faces;
}
function rebalance(g, rng) {
  const { S, edgesMark } = g;
  const N = S.cells.length;
  const canCross = (s) => s.kind === 'flat' || (s.kind === 'convex' && edgesMark.get(s.edge) === 'blue');
  const nbs = (c) => { const C = S.cells[c]; const r = []; for (const d of S.tangentDirs(C.n)) { const s = S.step(C.p, C.n, d); if (canCross(s)) { const id = S.cellId(s.p, s.n); if (id >= 0) r.push([id, d]); } } return r; };
  const headDirOf = (h, q) => { for (const [id, d] of nbs(h)) if (id === q) return neg(d); return -1; };
  const headFace = (a) => faceOf(S.cells[a.cells[a.cells.length - 1]]);
  // 面ごとに「空の盤面で外へ出られる向き」の数を数え、その数に応じて偏りの上限を決める
  const empty = new Int32Array(N).fill(-1);
  const faceCells = new Map();
  S.cells.forEach((c, i) => { const k = faceOf(c); if (!faceCells.has(k)) faceCells.set(k, []); faceCells.get(k).push(i); });
  const limitOf = new Map();
  for (const [k, cs] of faceCells) {
    const sample = cs.filter((_, i) => i % Math.max(1, Math.floor(cs.length / 12)) === 0);
    let nd = 0;
    for (const d of S.tangentDirs(S.cells[cs[0]].n)) {
      let ok = 0; for (const i of sample) if (trace(S, i, d, edgesMark, empty, new Set([i])).ok) ok++;
      if (ok >= sample.length * 0.3) nd++;
    }
    limitOf.set(k, nd >= 4 ? 0.34 : nd === 3 ? 0.42 : 0.6);
  }
  const capOf = (k, tot) => Math.max(1, Math.floor(tot * (limitOf.get(k) || 0.34) + 0.5));
  const owner = new Int32Array(N).fill(-1);
  const reown = () => { owner.fill(-1); g.arrows.forEach((a, i) => a.cells.forEach((c) => (owner[c] = i))); };
  let budget = g.cfg.rbBudget ?? 250;   // 解けるかの確認回数の上限(重くしない)
  // 付け替え案:①逆向き ②頭を隣の線の尾へ1マス伸ばす ③頭の1マスを隣の線の尾に渡す
  const moves = (a) => {
    const out = [];
    const C = a.cells, h = C[C.length - 1];
    if (C.length >= 2) { const rv = C.slice().reverse(); const d = headDirOf(rv[rv.length - 1], rv[rv.length - 2]); if (d >= 0) out.push([{ a, cells: rv, dir: d }]); }
    for (const [x] of nbs(h)) {
      const bi = owner[x]; if (bi < 0) continue; const b = g.arrows[bi];
      if (b === a || b.cells[0] !== x || b.cells.length <= (b.key ? 12 : 3)) continue;
      const d = headDirOf(x, h); if (d < 0) continue;
      out.push([{ a, cells: [...C, x], dir: d }, { a: b, cells: b.cells.slice(1), dir: b.dir }]);
    }
    // ④ 隣の線の頭を1マスもらう(相手は1マス縮んで頭の向きが変わる)
    for (const [x] of nbs(h)) {
      const bi = owner[x]; if (bi < 0) continue; const b = g.arrows[bi];
      if (b === a || b.cells[b.cells.length - 1] !== x || b.cells.length <= (b.key ? 12 : 3)) continue;
      const d = headDirOf(x, h), bd = headDirOf(b.cells[b.cells.length - 2], b.cells[b.cells.length - 3]);
      if (d < 0 || bd < 0) continue;
      out.push([{ a, cells: [...C, x], dir: d }, { a: b, cells: b.cells.slice(0, -1), dir: bd }]);
    }
    // ⑤ 自分の頭を隣の線の頭の先につなぐ(相手が1マス伸び、自分は1マス縮む)
    if (C.length >= 4) {
      const d = headDirOf(C[C.length - 2], C[C.length - 3]);
      if (d >= 0) for (const [x] of nbs(h)) {
        const bi = owner[x]; if (bi < 0) continue; const b = g.arrows[bi];
        if (b === a || b.cells[b.cells.length - 1] !== x) continue;
        const bd = headDirOf(h, x); if (bd < 0) continue;
        out.push([{ a, cells: C.slice(0, -1), dir: d }, { a: b, cells: [...b.cells, h], dir: bd }]);
      }
    }
    if (C.length >= 4) {
      const d = headDirOf(C[C.length - 2], C[C.length - 3]);
      if (d >= 0) for (const [x] of nbs(h)) {
        const bi = owner[x]; if (bi < 0) continue; const b = g.arrows[bi];
        if (b === a || b.cells[0] !== x) continue;
        out.push([{ a, cells: C.slice(0, -1), dir: d }, { a: b, cells: [h, ...b.cells], dir: b.dir }]);
      }
    }
    return out;
  };
  for (let pass = 0; pass < 6 && budget > 0; pass++) {
    let any = false;
    reown();
    const faces = faceDirCounts(g);
    const over = [];
    for (const [k, v] of faces) {
      const tot = v.reduce((x, y) => x + y, 0);
      if (tot < 3) continue;
      const mx = Math.max(...v);
      if (mx > capOf(k, tot)) over.push([k, v.indexOf(mx)]);
    }
    for (const [k, dom] of shuffle(over, rng)) {
      const v = faces.get(k);
      for (const a of shuffle(g.arrows.filter((z) => z.dir === dom && headFace(z) === k), rng)) {
        if (budget <= 0) break;
        if (v[dom] <= capOf(k, v.reduce((x, y) => x + y, 0))) break;
        const mvs = moves(a);
        for (const mv of shuffle(mvs, rng)) {
          const nd = mv[0].dir, nk = faceOf(S.cells[mv[0].cells[mv[0].cells.length - 1]]);
          if (nd === dom && nk === k) continue;
          // 付け替えで動く頭(自分と相手)をまとめて数え直し、偏りが全体で減るときだけ試す
          const before = [], after = [];
          for (const m of mv) { before.push([headFace(m.a), m.a.dir]); after.push([faceOf(S.cells[m.cells[m.cells.length - 1]]), m.dir]); }
          const over = (k2, arr) => { const tot = arr.reduce((x, y) => x + y, 0); return Math.max(0, Math.max(...arr) - capOf(k2, tot)); };
          const touched = new Set([...before, ...after].map((x) => x[0]));
          let ex0 = 0, ex1 = 0; const tmp = new Map();
          for (const k2 of touched) { const arr = (faces.get(k2) || [0, 0, 0, 0, 0, 0]).slice(); ex0 += over(k2, arr); tmp.set(k2, arr); }
          for (const [k2, d2] of before) tmp.get(k2)[d2]--;
          for (const [k2, d2] of after) tmp.get(k2)[d2]++;
          for (const [k2, arr] of tmp) ex1 += over(k2, arr);
          if (ex1 >= ex0) continue;
          const saves = mv.map((m) => ({ m, cells: m.a.cells, dir: m.a.dir }));
          mv.forEach((m) => { m.a.cells = m.cells; m.a.dir = m.dir; });
          budget--;
          if (solvable(g)) {
            for (const [k2, arr] of tmp) faces.set(k2, arr);
            v.splice(0, 6, ...faces.get(k));
            reown(); any = true; break;
          }
          saves.forEach((x) => { x.m.a.cells = x.cells; x.m.a.dir = x.dir; });
        }
      }
    }
    if (!any) break;
  }
  // 「出られる向きの数に応じた上限」を超える面の数(評価用)
  let bad = 0;
  for (const [k, v] of faceDirCounts(g)) { const tot = v.reduce((x, y) => x + y, 0); if (tot >= 3 && Math.max(...v) > capOf(k, tot)) bad++; }
  g.biasFaces = bad;
}

// 仕上げ:どうしても埋まらなかった1〜数マスの空白を、曲がり角マスにする(解けるときだけ)
function holesToTurns(g) {
  const { S, arrows, edgesMark } = g;
  const used = new Uint8Array(S.cells.length);
  arrows.forEach((a) => a.cells.forEach((c) => (used[c] = 1)));
  const empty = new Int32Array(S.cells.length).fill(-1);
  for (let c = 0; c < used.length; c++) {
    if (used[c] || S.turn.has(c)) continue;
    for (const d of S.tangentDirs(S.cells[c].n)) {
      if (!trace(S, c, d, edgesMark, empty, new Set([c])).ok) continue;
      S.turn.set(c, d);
      if (solvable(g)) break;
      S.turn.delete(c);
    }
    // どの向きにも外へ出られない奥まったマス:通る線が無ければ向きは何でもよいので、解ける向きを選ぶ
    if (!S.turn.has(c)) for (const d of S.tangentDirs(S.cells[c].n)) {
      S.turn.set(c, d);
      if (solvable(g)) break;
      S.turn.delete(c);
    }
  }
}

function countHoles(g) {
  const used = new Uint8Array(g.S.cells.length);
  g.arrows.forEach((a) => a.cells.forEach((c) => (used[c] = 1)));
  let k = 0;
  for (let i = 0; i < used.length; i++) if (!used[i] && !(g.S.turn && g.S.turn.has(i))) k++;
  return k;
}

// 仕上げ:残った穴に、隣の線の尾か頭を伸ばす。伸ばすたびに全体を解いてみて、解けるときだけ残す。
let solveCalls = 0;
function solvable(g) {
  solveCalls++;
  // 番号ではなく並び順で扱う(つなぎ替えの途中は番号が並び順とずれるため)
  // 速くするため、ぶつかった矢印は「ぶつかった相手」が外れたときだけ調べ直す。
  // 壁や自分の体で止まる矢印は、ほかが外れても道が変わらないので、その時点で解けない。
  const { S, arrows, edgesMark } = g;
  const N = arrows.length;
  const occ = new Int32Array(S.cells.length).fill(-1);
  arrows.forEach((a, i) => a.cells.forEach((c) => (occ[c] = i)));
  const waiters = new Array(N);
  const done = new Uint8Array(N);
  const queue = [];
  for (let i = N - 1; i >= 0; i--) queue.push(i);
  let removed = 0;
  while (queue.length) {
    const i = queue.pop();
    if (done[i]) continue;
    const a = arrows[i];
    const tr = trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells));
    if (tr.ok) {
      done[i] = 1; removed++;
      a.cells.forEach((c) => (occ[c] = -1));
      if (waiters[i]) { for (const w of waiters[i]) queue.push(w); waiters[i] = null; }
    } else if (tr.blockedBy !== undefined) {
      (waiters[tr.blockedBy] || (waiters[tr.blockedBy] = [])).push(i);
    } else return false;
  }
  return removed === N;
}
function plugHoles(g) {
  const { S, arrows, edgesMark } = g;
  const N = S.cells.length;
  const canCross = (s) => s.kind === 'flat' || (s.kind === 'convex' && edgesMark.get(s.edge) === 'blue');
  const nbs = (c) => { const C = S.cells[c]; const r = []; for (const d of S.tangentDirs(C.n)) { const s = S.step(C.p, C.n, d); if (canCross(s)) { const id = S.cellId(s.p, s.n); if (id >= 0) r.push([id, s.dir, d]); } } return r; };
  const owner = new Int32Array(N).fill(-1);
  arrows.forEach((a) => a.cells.forEach((c) => (owner[c] = a.id)));
  const headDirOf = (h, q) => { for (const [id, , d] of nbs(h)) if (id === q) return neg(d); return -1; };
  const isTurn = (c) => S.turn && S.turn.has(c);
  // 穴 h を、隣の線の尾・頭を伸ばすか、穴の中に新しい線を置いて埋める。解けるときだけ残す
  const tryFill = (h) => {
    for (const [x] of nbs(h)) {
      if (owner[x] < 0) continue;
      const a = arrows[owner[x]];
      const save = { cells: a.cells, dir: a.dir };
      const tries = [];
      if (a.cells[0] === x) tries.push({ cells: [h, ...a.cells], dir: a.dir });
      if (a.cells[a.cells.length - 1] === x) { const d = headDirOf(h, x); if (d >= 0) tries.push({ cells: [...a.cells, h], dir: d }); }
      for (const t of tries) {
        a.cells = t.cells; a.dir = t.dir;
        if (solvable(g)) { owner[h] = a.id; return true; }
        a.cells = save.cells; a.dir = save.dir;
      }
    }
    const path = [h]; const inP = new Set(path);
    for (let k = 0; k < 12; k++) {
      const cur = path[path.length - 1];
      const nx = nbs(cur).find(([id]) => owner[id] < 0 && !inP.has(id) && !isTurn(id));
      if (!nx) break;
      path.push(nx[0]); inP.add(nx[0]);
    }
    for (let len = path.length; len >= 2; len--) {
      for (const cs of [path.slice(0, len), path.slice(0, len).reverse()]) {
        const d = headDirOf(cs[cs.length - 1], cs[cs.length - 2]);
        if (d < 0) continue;
        const na = { id: arrows.length, cells: cs, dir: d };
        arrows.push(na);
        if (solvable(g)) { cs.forEach((c) => (owner[c] = na.id)); return true; }
        arrows.pop();
      }
    }
    return false;
  };
  // 線に囲まれた穴:囲む線の曲がり角 m(u→m→w)を穴 h に付け替える(u→h→w)。
  // 空いた m を tryFill で埋められたときだけ残す
  const tryShift = (h) => {
    for (const [u] of nbs(h)) {
      if (owner[u] < 0) continue;
      const a = arrows[owner[u]];
      const i = a.cells.indexOf(u);
      for (const j of [i - 2, i + 2]) {
        if (j < 0 || j >= a.cells.length) continue;
        const w = a.cells[j];
        if (!nbs(h).some(([id]) => id === w)) continue;
        const mi = (i + j) / 2, m = a.cells[mi];
        const save = { cells: a.cells, dir: a.dir };
        const cells = a.cells.slice(); cells[mi] = h;
        let dir = a.dir;
        // 頭の手前を付け替えたときは、頭の向き(最後に進む向き)も変わる
        if (mi === cells.length - 2) { dir = headDirOf(cells[mi + 1], h); if (dir < 0) continue; }
        a.cells = cells; a.dir = dir;
        owner[h] = a.id; owner[m] = -1;
        if (solvable(g) && tryFill(m)) return true;
        a.cells = save.cells; a.dir = save.dir;
        owner[h] = -1; owner[m] = a.id;
      }
    }
    return false;
  };
  // 大きな立体では、解けるかの確認回数に上限を置く(残りの穴は曲がり角マスになる)
  const limit = solveCalls + (g.cfg.plugBudget ?? Infinity);
  for (let pass = 0; pass < 4; pass++) {
    let any = false;
    for (let h = 0; h < N; h++) {
      if (solveCalls > limit) break;
      if (owner[h] >= 0 || isTurn(h)) continue;
      if (tryFill(h) || tryShift(h)) any = true;
    }
    if (!any) break;
  }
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

export const PROBE = { on: false, log: [] };
function probeBias(tag, S, arrows) {
  if (!PROBE.on) return;
  const faces = new Map();
  for (const a of arrows) { if (a.dead || a.gone || a.dir < 0) continue; const k = faceOf(S.cells[a.cells[a.cells.length - 1]]); if (!faces.has(k)) faces.set(k, [0,0,0,0,0,0]); faces.get(k)[a.dir]++; }
  let sm = 0, tt = 0; for (const v of faces.values()) { const t = v.reduce((x, y) => x + y, 0); if (t < 4) continue; sm += Math.max(...v); tt += t; }
  PROBE.log.push([tag, tt ? sm / tt : 0]);
}
export function generateOnce(cfg, seed) {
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
  // 半分強は「壁の手前」に置く:壁(へこんだ角)へ向いた矢印も、ここで曲がって外へ出られるようになる。
  // 壁に挟まれた面は出口の向きが限られ、同じ向きの矢印ばかりになりやすいので、その偏りを崩す役。
  const wallTurns = Math.ceil((cfg.turn || 0) * 0.6);
  const wallSide = (c) => {
    const C = S.cells[c];
    for (const w of shuffle(S.tangentDirs(C.n).slice(), rng)) {
      const s1 = S.step(C.p, C.n, w);
      let near = s1.kind === 'concave';
      if (!near && s1.kind === 'flat') near = S.step(s1.p, s1.n, w).kind === 'concave';
      if (!near) continue;
      if (S.step(C.p, C.n, neg(w)).kind !== 'flat') continue;     // 後ろに矢印が並べる列があること
      const ds = shuffle(S.tangentDirs(C.n).filter((d) => d !== w && d !== neg(w)), rng);
      for (const d of ds) if (trace(S, c, d, edgesMark, empty, new Set([c])).ok) return d;
    }
    return -1;
  };
  for (let k = 0, t = 0; k < (cfg.turn || 0) && t < 1200; t++) {
    const c = Math.floor(rng() * N);
    const C = S.cells[c];
    let wd = -1;
    if (k < wallTurns && t < 900) { wd = wallSide(c); if (wd < 0) continue; }
    // ほかの曲がり角マスと同じ面の同じ列・行に置かない(道が行き来して回り続けないように)
    let clash = false;
    for (const [o] of S.turn) {
      const O = S.cells[o];
      if (O.n !== C.n) continue;
      const same = [0, 1, 2].filter((ax) => O.p[ax] === C.p[ax]).length;
      if (same >= 2) { clash = true; break; }
    }
    if (clash) continue;
    const d = wd >= 0 ? wd : S.tangentDirs(C.n)[Math.floor(rng() * 4)];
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

  const fdCount = new Map();   // 面ごと・向きごとの頭の数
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
      const fdOf = (id, d) => { const v = fdCount.get(faceOf(S.cells[id])); return v ? v[d] : 0; };
      const nearEnd = cells.length >= target - 2;
      if (cells.length === 1) {
        // 最初の一歩:始点が頭になったときの向き(一歩目の逆)が、その面で少ない向きになるように
        shuffle(moves, rng); moves.sort((x, y) => (x.nb - y.nb) * 2 + fdOf(st, neg(x.od)) - fdOf(st, neg(y.od))); m = moves[0];
      } else if (nearEnd) {
        // 終わり際:回り込まず、その面で少ない向きへ進む(線の終わりが頭になったときの向き)
        shuffle(moves, rng); moves.sort((x, y) => (x.nb - y.nb) * 2 + fdOf(x.id, x.dir) - fdOf(y.id, y.dir)); m = moves[0];
      }
      else if (wrap && rng() < 0.75) m = wrap;            // 青い角があれば隣の面へ回り込む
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
      // その面にまだ少ない向きを優先する(同じ面に同じ向きが固まらないように)。
      // 同じくらいなら、飛ぶ道の短い方の端を頭にする(長い体でほかの線をふさぎ、自分は抜け道の近くにいる)
      const fdc = (cs, d) => { const v = fdCount.get(faceOf(S.cells[cs[cs.length - 1]])); return v ? v[d] : 0; };
      if (opts.length === 2) {
        const ca = fdc(opts[0][0], opts[0][1]), cb = fdc(opts[1][0], opts[1][1]);
        if (ca !== cb) opts.sort((x, y) => fdc(x[0], x[1]) - fdc(y[0], y[1]));
        else if (rng() < cfg.shortLane) opts.sort((x, y) => x[2] - y[2]);
        else shuffle(opts, rng);
      }
      if (opts.length) fit = opts[0];
    }
    if (!fit) continue;
    add(fit[0], fit[1]);
    { const k = faceOf(S.cells[fit[0][fit[0].length - 1]]); if (!fdCount.has(k)) fdCount.set(k, [0, 0, 0, 0, 0, 0]); fdCount.get(k)[fit[1]]++; }
  }

  probeBias('2', S, arrows);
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

  probeBias('2b', S, arrows);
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
    // 逆向きにして出られる線のうち、面の向きの偏りがいちばん良くなる線を選ぶ
    const fdAll = new Map();
    for (const z of arrows) { if (z.dead) continue; const k = faceOf(S.cells[z.cells[z.cells.length - 1]]); if (!fdAll.has(k)) fdAll.set(k, [0, 0, 0, 0, 0, 0]); fdAll.get(k)[z.dir]++; }
    const fdv = (cs, d) => { const v = fdAll.get(faceOf(S.cells[cs[cs.length - 1]])); return v ? v[d] : 0; };
    let pick = null, found = 0;
    for (const id of cand) {
      const a = arrows[id], r = reverseOf(a);
      if (!r) continue;
      const tr = trace(S, r.cells[r.cells.length - 1], r.dir, edgesMark, occ, new Set(r.cells));
      if (!tr.ok) continue;
      const gain = fdv(a.cells, a.dir) - 1 - fdv(r.cells, r.dir) - (a.key || a.fan ? 100 : 0);
      if (!pick || gain > pick.gain) pick = { a, r, gain };
      if (++found >= 3) break;
    }
    if (pick) { pick.a.cells = pick.r.cells; pick.a.dir = pick.r.dir; dbg.rev++; continue; }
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
        // 出られる向きを優先し、どちらも同じなら面に少ない向きにする
        const rOk = r && trace(S, r.cells[r.cells.length - 1], r.dir, edgesMark, occ, sets).ok;
        if (rOk) { const fOk = trace(S, f.cells[f.cells.length - 1], f.dir, edgesMark, occ, sets).ok; if (!fOk || fdv(r.cells, r.dir) <= fdv(f.cells, f.dir)) return r; }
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

  probeBias('3', S, arrows);
  // ④ 空白を埋める。外す順番を決め、各線が「外れるときに通る道」を記録してから、
  //    順番を崩さない形でだけ ①尾を伸ばす ②頭を道の方へ伸ばす ③空白に新しい線を差し込む を繰り返す。
  //    ord[a] = 外す順番(小さいほど先)。users[c] = マス c を通って外れる線の一覧。
  const ordv = [];
  const laneOf = [];
  const users = Array.from({ length: N }, () => []);
  {
    const left = new Set(arrows.map((a) => a.id));
    let k = 0;
    for (let guard = 0; left.size && guard < arrows.length + 5; guard++) {
      const free = [];
      for (const id of left) { const a = arrows[id]; const tr = trace(S, a.cells[a.cells.length - 1], a.dir, edgesMark, occ, new Set(a.cells)); if (tr.ok) free.push([id, tr]); }
      if (!free.length) break;
      for (const [id, tr] of free) { ordv[id] = k++; laneOf[id] = tr.steps.map((st) => st.id); }
      for (const [id] of free) { arrows[id].cells.forEach((c) => (occ[c] = -1)); left.delete(id); }
    }
    arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));
    arrows.forEach((a) => laneOf[a.id].forEach((c) => users[c].push(a.id)));
  }
  const fd4 = new Map();
  const fdKey = (cs) => faceOf(S.cells[cs[cs.length - 1]]);
  const fdGet = (cs, d) => { const v = fd4.get(fdKey(cs)); return v ? v[d] : 0; };
  const fdAdd = (cs, d, k = 1) => { const key = fdKey(cs); if (!fd4.has(key)) fd4.set(key, [0, 0, 0, 0, 0, 0]); fd4.get(key)[d] += k; };
  arrows.forEach((a) => fdAdd(a.cells, a.dir));
  const minUser = (c, except) => { let m = Infinity; for (const u of users[c]) if (u !== except && ordv[u] < m) m = ordv[u]; return m; };
  const isHole = (c) => c >= 0 && occ[c] === -1 && !ban[c];
  const capOf = (a) => (a.key ? spMax : cfg.maxLen + cfg.minLen);
  let maxOrd = arrows.length;
  for (let round = 0; round < 40; round++) {
    let changed = false;
    // ① 尾を空白へ伸ばす(そのマスを通る線がすべて自分より後に外れるなら、ふさいでも順番は崩れない)
    for (const a of shuffle(arrows.slice(), rng)) {
      if (a.cells.length >= capOf(a)) continue;
      for (const d of shuffle(S.tangentDirs(S.cells[a.cells[0]].n).slice(), rng)) {
        const t = stepTo(a.cells[0], d);
        if (!t || !isHole(t.id) || minUser(t.id, -1) <= ordv[a.id]) continue;
        a.cells.unshift(t.id); occ[t.id] = a.id; changed = true; break;
      }
    }
    // ② 頭を、自分の飛ぶ道の最初のマスへ伸ばす(道が1マス短くなるだけなので自分は困らない)
    for (const a of shuffle(arrows.slice(), rng)) {
      if (a.cells.length >= capOf(a)) continue;
      const y = laneOf[a.id][0];
      if (y === undefined || !isHole(y) || minUser(y, a.id) <= ordv[a.id]) continue;
      const nd = headDir(y, a.cells[a.cells.length - 1]);
      if (nd < 0) continue;
      fdAdd(a.cells, a.dir, -1);
      a.cells.push(y); a.dir = nd; occ[y] = a.id;
      fdAdd(a.cells, a.dir);
      laneOf[a.id].shift();
      users[y] = users[y].filter((u) => u !== a.id);
      changed = true;
    }
    // ③ 空白に新しい線を差し込む。外す順番は「その線に体を横切られる線」より前、かつ道をふさぐ線より後
    for (let c0 = 0; c0 < N; c0++) {
      if (!isHole(c0)) continue;
      const cells = [c0]; const inP = new Set(cells); let dir = -1;
      while (cells.length < cfg.maxLen) {
        const cur = cells[cells.length - 1];
        const moves = [];
        for (const od of S.tangentDirs(S.cells[cur].n)) {
          if (dir >= 0 && od === neg(dir)) continue;
          const t = stepTo(cur, od);
          if (!t || !isHole(t.id) || inP.has(t.id)) continue;
          let nb = 0; for (const d2 of S.tangentDirs(S.cells[t.id].n)) { const t2 = stepTo(t.id, d2); if (t2 && isHole(t2.id) && !inP.has(t2.id)) nb++; }
          moves.push({ id: t.id, dir: t.dir, nb });
        }
        if (!moves.length) break;
        shuffle(moves, rng); moves.sort((x, y) => x.nb - y.nb);
        cells.push(moves[0].id); inP.add(moves[0].id); dir = moves[0].dir;
      }
      if (cells.length < 2) {
        // 1マスだけの穴:隣の線の尾を1マス借りて、2マスの線として差し込む
        for (const d0 of shuffle(S.tangentDirs(S.cells[c0].n).slice(), rng)) {
          const t0 = stepTo(c0, d0);
          if (!t0 || t0.id < 0 || occ[t0.id] < 0) continue;
          const b = arrows[occ[t0.id]];
          if (b.cells[0] !== t0.id || b.cells.length <= (b.key ? spMin : 3)) continue;
          const x = t0.id;
          occ[x] = -1;
          let ins = null;
          const pairs = [[c0, x], [x, c0]];
          pairs.sort((P, Q) => fdGet(P, headDir(P[1], P[0])) - fdGet(Q, headDir(Q[1], Q[0])));
          for (const cs of pairs) {
            const d = headDir(cs[1], cs[0]);
            if (d < 0) continue;
            let tMax = Math.min(minUser(c0, -1), minUser(x, -1));
            const t = tMax === Infinity ? maxOrd + 1 + rng() * 0.5 : tMax - 0.001 - rng() * 0.0005;
            if (t <= ordv[b.id] - 1e9) continue;
            const tr = trace(S, cs[1], d, edgesMark, occ, new Set(cs), -1, (id) => ordv[id] < t);
            if (tr.ok) { ins = { cs, d, t, lane: tr.steps.map((st) => st.id) }; break; }
          }
          if (!ins) { occ[x] = b.id; continue; }
          b.cells.shift();
          if (ins.t > maxOrd) maxOrd = Math.ceil(ins.t);
          fdAdd(ins.cs, ins.d);
          const na = { id: arrows.length, cells: ins.cs, dir: ins.d };
          arrows.push(na); ordv[na.id] = ins.t; laneOf[na.id] = ins.lane;
          na.cells.forEach((c) => (occ[c] = na.id));
          ins.lane.forEach((c) => users[c].push(na.id));
          changed = true;
          break;
        }
        continue;
      }
      let best = null;
      for (let cut = 0; cut <= cells.length - 2 && !best; cut++) {
        for (const cs of [cells.slice(0, cells.length - cut), cells.slice(cut).reverse()]) {
          if (cs.length < 2) continue;
          const d = headDir(cs[cs.length - 1], cs[cs.length - 2]);
          if (d < 0) continue;
          let tMax = Infinity; for (const c of cs) tMax = Math.min(tMax, minUser(c, -1));
          const t = tMax === Infinity ? ++maxOrd + rng() * 0.5 : tMax - 0.001 - rng() * 0.0005;
          const tr = trace(S, cs[cs.length - 1], d, edgesMark, occ, new Set(cs), -1, (id) => ordv[id] < t);
          if (!tr.ok) continue;
          const sc = cs.length - 1.5 * fdGet(cs, d);
          if (!best || sc > best.sc) best = { cs, d, t, sc, lane: tr.steps.map((st) => st.id) };
        }
      }
      if (!best) continue;
      const a = { id: arrows.length, cells: best.cs, dir: best.d };
      fdAdd(best.cs, best.d);
      arrows.push(a); ordv[a.id] = best.t; laneOf[a.id] = best.lane;
      a.cells.forEach((c) => (occ[c] = a.id));
      best.lane.forEach((c) => users[c].push(a.id));
      changed = true;
    }
    if (!changed) break;
  }
  probeBias('4', S, arrows);
  return { S, arrows, edgesMark, cfg, dbg };
}

