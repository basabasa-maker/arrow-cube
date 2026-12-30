import * as THREE from 'three';
import { TrackballControls } from '../vendor/TrackballControls.js';
import { DIRS, generate, decodeBoard, levelConfig, trace, MAX_LEVEL } from './game.js';
import { APP_VERSION, BUILD_DATE, CHANGELOG } from './version.js';
import { sfx, unlockAudio, setSound } from './audio.js';

// ---------- 保存データ ----------
const STORE_KEY = 'arrowcube.save.v1';
const save = Object.assign({ level: 1, maxLevel: 1, sound: true, seenGold: false, seenBlue: false },
  JSON.parse(localStorage.getItem(STORE_KEY) || '{}'));
// 端末間の同期:到達レベル・今のレベル・途中の保存が変わったら、時刻を付けて置き場へ送る
const SYNC_URL = 'https://arrow-136-66-77-212.sslip.io/p/';
const syncSig = () => JSON.stringify([save.level, save.maxLevel, save.progress ? save.progress.at : 0]);
let lastSyncSig = syncSig();
let syncTimer = 0;
const persist = () => {
  const sig = syncSig();
  if (sig !== lastSyncSig) { lastSyncSig = sig; save.syncT = Date.now(); if (save.syncId) { clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, 1500); } }
  localStorage.setItem(STORE_KEY, JSON.stringify(save));
};
// 1.5.0 でレベル60まで増えた。以前はレベル30までで止まっていたので、30まで来ていた人は31から遊べるようにする
if (!save.v15) { if (save.maxLevel >= 30) save.maxLevel = 31; save.v15 = true; persist(); }
// 1.6.0 でレベル90まで増えた。以前はレベル60が上限で、60をクリアしても到達レベルが60のまま止まっていたので、61から遊べるようにする
if (!save.v161) { if (save.maxLevel >= 60) { save.maxLevel = Math.max(save.maxLevel, 61); save.level = 61; } save.v161 = true; persist(); }
if (!save.v163) { if (save.maxLevel >= 60 && save.maxLevel < 77) { save.maxLevel = 77; save.level = 77; } save.v163 = true; persist(); }
// 1.12.0 でレベル100まで増えた。90が上限だった間は、90をクリアしても到達レベルが90のまま止まっていたので、91を選べるようにする
// (今のレベルと途中の保存は変えない。同期の時刻も進めない:進めると、別の端末の新しい途中保存より優先されてしまう)
if (!save.v112) { if (save.maxLevel === 90) save.maxLevel = 91; save.v112 = true; lastSyncSig = syncSig(); persist(); }
// ---------- 端末間の同期 ----------
let syncState = '';   // 設定画面に出す状態
function syncPayload() { return { maxLevel: save.maxLevel, level: save.level, progress: save.progress || null, t: save.syncT || 0 }; }
// 置き場の記録を取り込む。atStart のときは、今のレベルもほかの端末に合わせる
function applyRemote(r, atStart) {
  if (!r || !r.maxLevel) return false;
  let levelChanged = false;
  if (r.maxLevel > save.maxLevel) save.maxLevel = Math.min(MAX_LEVEL, r.maxLevel);
  if ((r.t || 0) > (save.syncT || 0)) {
    if (atStart && r.level !== save.level) { save.level = Math.max(1, Math.min(save.maxLevel, r.level)); levelChanged = true; }
    if (r.progress) save.progress = r.progress; else delete save.progress;
    save.syncT = r.t;
  }
  lastSyncSig = syncSig();
  localStorage.setItem(STORE_KEY, JSON.stringify(save));
  return levelChanged;
}
function syncDone() { const d = new Date(); syncState = `オン(${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} にそろえた)`; showSyncState(); }
function syncFail() { syncState = 'オン(電波がないので、つながったら送ります)'; showSyncState(); }
function showSyncState() {
  const el = document.getElementById('sync-status');
  if (el) el.textContent = save.syncId ? (syncState || 'オン') : 'オフ';
  const b = document.getElementById('btn-sync');
  if (b) b.textContent = save.syncId ? '合言葉を変える' : '合言葉を設定';
}
async function pushSync(keepalive = false) {
  clearTimeout(syncTimer);
  if (!save.syncId) return;
  try {
    const r = await fetch(SYNC_URL + save.syncId, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(syncPayload()), keepalive });
    if (!r.ok) throw new Error(r.status);
    applyRemote(await r.json(), false);
    syncDone();
  } catch { syncFail(); }
}
// 取り込んでから、こちらの記録も送る(置き場では到達レベルは大きい方、ほかは新しい方が残る)
async function pullSync(atStart, timeoutMs = 4000) {
  if (!save.syncId) return false;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(SYNC_URL + save.syncId, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const changed = applyRemote(await r.json(), atStart);
    pushSync();
    return changed;
  } catch { syncFail(); return false; } finally { clearTimeout(timer); }
}
async function syncIdFrom(pass) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('arrowcube:' + pass));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
document.addEventListener('visibilitychange', () => {
  if (!save.syncId) return;
  if (document.visibilityState === 'hidden') pushSync(true);
  else pullSync(false).then(() => { const m = document.getElementById('max-level'); if (m) m.textContent = save.maxLevel; });
});

// 事前に作っておいた盤面(levels/boards.json)。読めないときだけその場で作る
let BOARDS = null;
setSound(save.sound);
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- 見た目の定数 ----------
const COLORS = {
  bg: 0xbccbe6, face: 0xf7f9fd, outline: 0xc3cde0,
  arrow: 0x1f3a8a, wrong: 0xe11d48, blue: 0x0ea5e9, gold: 0xf59e0b,
  ice: 0x7393c9, turn: 0xf08c00,
};
const LIFT = 0.025;     // 矢印を面から浮かせる量
const WIDTH = 0.28;     // 線の太さ(1マス=1)
const HEAD_W = 0.7, HEAD_L = 0.46;   // 矢じりは線より目立たせ、向きをひと目で分かるようにする
// タップ:画面上の1マスがこれより小さい所では、飛ばさずに寄って拡大する(指で押し分けられないため)
const MIN_CELL_PX = 15, ZOOM_CELL_PX = 22;

// ---------- three.js の準備 ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 3));
const scene = new THREE.Scene();
scene.background = new THREE.Color(COLORS.bg);
// 奥の面ほど背景色に溶かし、手前の矢印と見分けやすくする(毎フレーム距離に合わせて更新)
scene.fog = new THREE.Fog(COLORS.bg, 10, 100);
// 背景の色(設定で白と水色を切り替える)。白い背景では面も白いので、輪郭線を濃くして形を見せる
const BG = { white: { bg: 0xffffff, outline: 0x8593ad }, blue: { bg: 0xbccbe6, outline: 0xc3cde0 } };
const outlineMat = new THREE.LineBasicMaterial({ color: COLORS.outline });
function applyBg() {
  const key = save.bg === 'blue' ? 'blue' : 'white', t = BG[key];
  scene.background.setHex(t.bg); scene.fog.color.setHex(t.bg); outlineMat.color.setHex(t.outline);
  document.documentElement.classList.toggle('bg-blue', key === 'blue');
  document.querySelector('meta[name="theme-color"]').content = '#' + t.bg.toString(16).padStart(6, '0');
}
applyBg();
const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 500);
scene.add(camera);
scene.add(new THREE.AmbientLight(0xffffff, 1.6));
const camLight = new THREE.DirectionalLight(0xffffff, 1.4);
camLight.position.set(0.4, 0.8, 1);
camera.add(camLight);

const controls = new TrackballControls(camera, canvas);
controls.rotateSpeed = 2.2;   // 指の動きに対する回転量(小さいほど重い)
controls.zoomSpeed = 1.2;
controls.noPan = false;   // 2本指で動かすと平行移動(大きな立体の端を寄って見る)
controls.panSpeed = 0.6;
controls.staticMoving = false;
controls.dynamicDampingFactor = 0.3;  // 指を離した後の惰性(大きいほど早く止まる)

// pivot:立体の中心。始まりの回転はこれを回す。world:立体そのもの(角が原点)
const pivot = new THREE.Group();
scene.add(pivot);
const world = new THREE.Group();
pivot.add(world);

// ---------- 状態 ----------
let G = null;            // 生成した盤面
let occ = null;          // マス → 矢印番号
let arrowObjs = [];      // 矢印ごとの描画と経路
let surfaceMesh = null;
let hearts = 5, remaining = 0, busyEnd = false, removedCount = 0;
let misses = 0;          // ハートを減らした回数(0のままクリアでパーフェクト)
let removedOrder = [];   // 飛ばした順(保存用)
let intro = null;        // 始まりの回転 {t, dur}
let fitRadius = 5;
const anims = new Set();

// ---------- 形の作図 ----------
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
function cellCenter(c) {
  const n = DIRS[c.n];
  return new THREE.Vector3(c.p[0] + 0.5 + n[0] * 0.5, c.p[1] + 0.5 + n[1] * 0.5, c.p[2] + 0.5 + n[2] * 0.5);
}

function buildSurfaceMesh(S) {
  const pos = [], nor = [];
  for (const c of S.cells) {
    const n = DIRS[c.n];
    const a = c.n >> 1;
    const u = [0, 0, 0], w = [0, 0, 0];
    u[(a + 1) % 3] = 0.5; w[(a + 2) % 3] = 0.5;
    const cc = cellCenter(c);
    const q = (su, sw) => [cc.x + u[0] * su + w[0] * sw, cc.y + u[1] * su + w[1] * sw, cc.z + u[2] * su + w[2] * sw];
    let quad = [q(-1, -1), q(1, -1), q(1, 1), q(-1, -1), q(1, 1), q(-1, 1)];
    // 向きを外向きにそろえる
    const e1 = v3(quad[1]).sub(v3(quad[0])), e2 = v3(quad[2]).sub(v3(quad[0]));
    if (e1.cross(e2).dot(v3(n)) < 0) quad = [quad[0], quad[2], quad[1], quad[3], quad[5], quad[4]];
    quad.forEach((p) => { pos.push(...p); nor.push(...n); });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
    color: COLORS.face, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  }));
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 1), outlineMat);
  return { mesh: m, edges };
}

function buildEdgeMarks(S, marks) {
  const group = new THREE.Group();
  for (const color of ['blue', 'gold']) {
    const keys = [...marks].filter(([, v]) => v === color).map(([k]) => k);
    if (!keys.length) continue;
    const geo = new THREE.BoxGeometry(1.0, 0.16, 0.16);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: COLORS[color] }), keys.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1);
    keys.forEach((k, i) => {
      const e = S.edges.get(k);
      const p = new THREE.Vector3(e.mid[0] / 2, e.mid[1] / 2, e.mid[2] / 2);
      q.identity();
      if (e.axis === 1) q.setFromEuler(new THREE.Euler(0, 0, Math.PI / 2));
      if (e.axis === 2) q.setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
      m4.compose(p, q, s);
      mesh.setMatrixAt(i, m4);
    });
    group.add(mesh);
  }
  return group;
}

// ---------- 矢印の経路(線分の並び) ----------
// cells: マス番号の列。返り値 {segs:[{a,b,n,len}], cellArc:[各マス中心までの長さ], total}
function buildPath(S, cells) {
  const segs = [], cellArc = [0];
  let total = 0;
  const push = (a, b, n) => {
    const len = a.distanceTo(b);
    if (len < 1e-6) return;
    segs.push({ a, b, n, len }); total += len;
  };
  for (let i = 1; i < cells.length; i++) {
    const A = S.cells[cells[i - 1]], B = S.cells[cells[i]];
    const nA = v3(DIRS[A.n]), nB = v3(DIRS[B.n]);
    const cA = cellCenter(A).addScaledVector(nA, LIFT), cB = cellCenter(B).addScaledVector(nB, LIFT);
    if (A.n === B.n) {
      push(cA, cB, nA);
    } else {
      const same = A.p[0] === B.p[0] && A.p[1] === B.p[1] && A.p[2] === B.p[2];
      const dir = same ? nB.clone() : nB.clone().negate();
      const M = cellCenter(A).addScaledVector(dir, 0.5).addScaledVector(nA, LIFT).addScaledVector(nB, LIFT);
      push(cA, M, nA); push(M, cB, nB);
    }
    cellArc.push(total);
  }
  return { segs, cellArc, total };
}

function appendFlight(S, path, tr) {
  const last = path.segs.length ? path.segs[path.segs.length - 1].b : null;
  const c = S.cells[tr.endCell];
  const start = last || cellCenter(c).addScaledVector(v3(DIRS[c.n]), LIFT);
  const n = v3(DIRS[tr.lastN]), d = v3(DIRS[tr.lastDir]);
  const far = 60;
  if (tr.exit === 'flat') {
    path.segs.push({ a: start, b: start.clone().addScaledVector(d, far), n, len: far });
  } else {
    // 金の角:面から真上へ飛び立つ
    path.segs.push({ a: start, b: start.clone().addScaledVector(n, far), n: d, len: far });
  }
  path.total += far;
}

// 経路の [s0, s1] の部分を、平たいリボン+矢じりにする。
// 線分は端を伸ばさない(角から飛び出さないように)。
// 同じ面の中で曲がる所だけ、つなぎ目に正方形を置いてすき間を埋める。
// 面をまたぐ所は、線の幅の向きが両側で一致するので、そのままぴったりつながる。
function ribbonGeometry(path, s0, s1, geo) {
  const pos = [];
  const quad = (p1, p2, p3, p4) => pos.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z, p3.x, p3.y, p3.z, p2.x, p2.y, p2.z, p4.x, p4.y, p4.z);
  let acc = 0, prev = null;
  for (const sg of path.segs) {
    const a0 = acc, a1 = acc + sg.len;
    acc = a1;
    if (a1 <= s0 || a0 >= s1) continue;
    const t0 = Math.max(0, (s0 - a0) / sg.len), t1 = Math.min(1, (s1 - a0) / sg.len);
    const a = new THREE.Vector3().lerpVectors(sg.a, sg.b, t0);
    const b = new THREE.Vector3().lerpVectors(sg.a, sg.b, t1);
    const dir = new THREE.Vector3().subVectors(sg.b, sg.a).normalize();
    const sd = new THREE.Vector3().crossVectors(dir, sg.n).normalize().multiplyScalar(WIDTH / 2);
    quad(a.clone().add(sd), a.clone().sub(sd), b.clone().add(sd), b.clone().sub(sd));
    // 同じ面で向きが変わるつなぎ目 → 正方形で埋める
    if (prev && t0 === 0 && prev.n.equals(sg.n) && prev.dir.dot(dir) < 0.99) {
      const u = dir.clone().multiplyScalar(WIDTH / 2);
      const c = a;
      quad(c.clone().add(sd).sub(u), c.clone().sub(sd).sub(u), c.clone().add(sd).add(u), c.clone().sub(sd).add(u));
    }
    prev = { n: sg.n, dir, b, sd };
  }
  if (prev) {
    const hs = prev.sd.clone().normalize().multiplyScalar(HEAD_W / 2);
    const base = prev.b.clone().addScaledVector(prev.dir, -0.02);
    const tip = prev.b.clone().addScaledVector(prev.dir, HEAD_L);
    const l = base.clone().add(hs), r = base.clone().sub(hs);
    pos.push(l.x, l.y, l.z, r.x, r.y, r.z, tip.x, tip.y, tip.z);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeBoundingSphere();
}

function makeArrowObj(S, a) {
  const path = buildPath(S, a.cells);
  const geo = new THREE.BufferGeometry();
  const mat = new THREE.MeshBasicMaterial({ color: COLORS.arrow, side: THREE.DoubleSide, transparent: true });
  const mesh = new THREE.Mesh(geo, mat);
  const len = path.total;
  ribbonGeometry(path, 0, len, geo);
  world.add(mesh);
  return { a, mesh, geo, mat, len, gone: false, moving: false };
}

// 曲がり角マス:オレンジの丸に白い矢印(飛ぶ道がこの向きに曲がる)
function buildTurnMarks(S) {
  const group = new THREE.Group();
  if (!S.turn) return group;
  const disc = new THREE.MeshBasicMaterial({ color: COLORS.turn });
  const white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  for (const [c, d] of S.turn) {
    const C = S.cells[c];
    const n = v3(DIRS[C.n]), dv = v3(DIRS[d]);
    const center = cellCenter(C).addScaledVector(n, LIFT * 0.6);
    const m = new THREE.Mesh(new THREE.CircleGeometry(0.42, 28), disc);
    m.position.copy(center);
    m.lookAt(center.clone().add(n));
    group.add(m);
    const side = new THREE.Vector3().crossVectors(dv, n).normalize();
    const p0 = center.clone().addScaledVector(n, LIFT * 0.5);
    const tip = p0.clone().addScaledVector(dv, 0.28);
    const bl = p0.clone().addScaledVector(dv, -0.2).addScaledVector(side, 0.22);
    const br = p0.clone().addScaledVector(dv, -0.2).addScaledVector(side, -0.22);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([tip.x, tip.y, tip.z, bl.x, bl.y, bl.z, br.x, br.y, br.z], 3));
    group.add(new THREE.Mesh(g, white));
  }
  return group;
}

// 数字の氷の札(矢印の頭の上に数字)
function iceBadge(num) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const x = cv.getContext('2d');
  x.fillStyle = '#e0f2fe'; x.strokeStyle = '#38bdf8'; x.lineWidth = 10;
  x.beginPath(); x.roundRect(10, 10, 108, 108, 26); x.fill(); x.stroke();
  x.fillStyle = '#1f3a8a'; x.font = 'bold 64px -apple-system, "Hiragino Sans", sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(num), 64, 70);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex }));
  sp.scale.set(0.95, 0.95, 1);
  return sp;
}
function baseColor(o) { return o.wrong ? COLORS.wrong : o.frozen ? COLORS.ice : COLORS.arrow; }
function setIce(o) {
  const left = o.a.ice !== undefined ? o.a.ice - removedCount : 0;
  if (o.badge) { world.remove(o.badge); o.badge.material.map.dispose(); o.badge = null; }
  o.frozen = left > 0;
  if (!o.gone) o.mat.color.setHex(baseColor(o));
  if (!o.frozen) return;
  const C = G.S.cells[o.a.cells[o.a.cells.length - 1]];
  o.badge = iceBadge(left);
  o.badge.position.copy(cellCenter(C).addScaledVector(v3(DIRS[C.n]), 0.55));
  world.add(o.badge);
}

// ---------- レベルの読み込み ----------
function clearWorld() {
  world.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  world.clear();
  anims.clear();
}

// opts.intro:立体をゆっくり回して見せる / opts.ask:保存した続きがあれば聞く / opts.resume:保存した続きから始める
function loadLevel(level, opts = {}) {
  if (down && down.timer) clearTimeout(down.timer);
  preview = null;   // 長押しの道は盤面と一緒に消える
  level = Math.max(1, Math.min(MAX_LEVEL, level));
  clearWorld();
  save.level = level; persist();
  const cfg = levelConfig(level);
  G = (BOARDS && BOARDS[level] && decodeBoard(cfg, BOARDS[level])) || generate(cfg);
  const S = G.S;
  occ = new Int32Array(S.cells.length).fill(-1);
  G.arrows.forEach((a) => a.cells.forEach((c) => (occ[c] = a.id)));

  const sm = buildSurfaceMesh(S);
  surfaceMesh = sm.mesh;
  world.add(sm.mesh, sm.edges, buildEdgeMarks(S, G.edgesMark), buildTurnMarks(S));
  removedCount = 0;
  arrowObjs = G.arrows.map((a) => makeArrowObj(S, a));
  arrowObjs.forEach(setIce);
  world.position.set(-S.size[0] / 2, -S.size[1] / 2, -S.size[2] / 2);

  hearts = cfg.lives; remaining = G.arrows.length; busyEnd = false;
  misses = 0; removedOrder = []; setUndo(null); zoomAnim = null;
  fitRadius = 0.5 * Math.hypot(...S.size);
  resetView();
  hideOverlays();
  const p = savedProgress(level);
  if (p && opts.resume) { restoreProgress(p); setTimeout(() => toast(`保存した所から再開しました(残り${remaining}本)`), 50); }
  updateHud();
  showLevelHint(cfg, !!opts.intro);
  if (opts.intro && !(p && opts.resume)) startIntro();
  if (p && opts.ask && !opts.resume) $('ov-resume').classList.add('show');
}

// ---------- 始まりの回転 ----------
function startIntro() {
  intro = { t: 0, dur: 6.5 };
}
function stopIntro() { intro = null; }
function stepIntro(dt) {
  if (!intro) return;
  intro.t += dt;
  const k = Math.min(1, intro.t / intro.dur);
  const e = k < 0.5 ? 2 * k * k : 1 - 2 * (1 - k) * (1 - k);   // ゆっくり始まり、ゆっくり止まる
  pivot.rotation.set(0.55 * Math.sin(2 * Math.PI * e), 2 * Math.PI * e, 0);
  if (k >= 1) { pivot.rotation.set(0, 0, 0); intro = null; }
}

// ---------- 途中の保存 ----------
// 同じ盤面か確かめる印(盤面が作り直されたら古い保存は使わない)
function boardSig() {
  let h = G.arrows.length * 31 + G.S.cells.length;
  for (const a of G.arrows) h = (h * 33 + a.cells[0] * 7 + a.cells.length + a.dir) >>> 0;
  return h;
}
function savedProgress(level) {
  const p = save.progress;
  return p && p.level === level && p.sig === boardSig() ? p : null;
}
function saveProgress() {
  if (busyEnd || !G) return;
  save.progress = {
    level: save.level, sig: boardSig(), removed: removedOrder.slice(), hearts, misses,
    wrong: arrowObjs.filter((o) => o.wrong && !o.gone).map((o) => o.a.id), at: Date.now(),
  };
  persist();
  toast('保存しました。次に開くと続きから遊べます');
}
function restoreProgress(p) {
  for (const id of p.removed) {
    const o = arrowObjs[id];
    if (!o || o.gone) continue;
    o.a.cells.forEach((c) => (occ[c] = -1));
    o.gone = true; world.remove(o.mesh);
    remaining--; removedCount++; removedOrder.push(id);
  }
  for (const id of p.wrong) if (arrowObjs[id]) arrowObjs[id].wrong = true;
  arrowObjs.forEach((o) => { if (!o.gone) setIce(o); });
  hearts = p.hearts; misses = p.misses;
}
function clearProgress() { if (save.progress && save.progress.level === save.level) { delete save.progress; persist(); } }
let toastTimer = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function resetView() {
  stopIntro();
  pivot.rotation.set(0, 0, 0);
  const dir = new THREE.Vector3(...((G && G.cfg && G.cfg.view) || [1, 0.85, 1.5])).normalize();   // 形が分かりやすい向きを個別に決められる
  camera.up.set(0, 1, 0);
  controls.target.set(0, 0, 0);
  camera.position.copy(dir.multiplyScalar(fitDistance()));
  camera.lookAt(0, 0, 0);
  controls.minDistance = Math.min(fitRadius * 1.15, Math.max(6, fitRadius * 0.3));
  controls.maxDistance = fitRadius * 6;
}

function fitDistance() {
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
  const f = Math.min(vfov, hfov);
  return (fitRadius / Math.sin(f / 2)) * 1.0;
}

// ---------- タップ ----------
const ray = new THREE.Raycaster();
function pickArrow(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObject(surfaceMesh, false)[0];
  if (!hit) return null;
  const S = G.S;
  const local = world.worldToLocal(hit.point.clone());
  const n = hit.face.normal;
  const ni = Math.abs(n.x) > 0.5 ? (n.x > 0 ? 0 : 1) : Math.abs(n.y) > 0.5 ? (n.y > 0 ? 2 : 3) : (n.z > 0 ? 4 : 5);
  const nv = DIRS[ni];
  const p = [Math.floor(local.x - nv[0] * 0.5), Math.floor(local.y - nv[1] * 0.5), Math.floor(local.z - nv[2] * 0.5)];
  const id = S.cellId(p, ni);
  if (id < 0) return null;
  const cellPx = cellPixels(local, ni);
  if (occ[id] >= 0) return { o: arrowObjs[occ[id]], point: hit.point, cellPx };
  // 矢印のないマスを押したとき:隣に矢印が1本だけなら、それを押したことにする。
  // 2本以上あるとどちらか決められないので、何もしない(押し間違いでハートを減らさない)
  const near = new Set();
  for (const d of S.tangentDirs(ni)) {
    const s = S.step(p, ni, d);
    const nid = S.cellId(s.p, s.n);
    if (nid < 0 || occ[nid] < 0 || s.n !== ni) continue;   // 角の向こう(別の面)の矢印は拾わない
    if (cellCenter(S.cells[nid]).distanceTo(local) < 1.1) near.add(occ[nid]);
  }
  return { o: near.size === 1 ? arrowObjs[[...near][0]] : null, point: hit.point, cellPx, empty: true };
}
// 押した所の1マスが画面で何ピクセルに見えるか(斜めから見て潰れている向きの方で測る)
function cellPixels(local, ni) {
  const a = ni >> 1;
  const r = canvas.getBoundingClientRect();
  const toPx = (v) => { const w = world.localToWorld(v.clone()).project(camera); return new THREE.Vector2((w.x + 1) * r.width / 2, (1 - w.y) * r.height / 2); };
  const p0 = toPx(local);
  let min = Infinity;
  for (const k of [(a + 1) % 3, (a + 2) % 3]) {
    const t = local.clone(); t.setComponent(k, t.getComponent(k) + 1);
    min = Math.min(min, toPx(t).distanceTo(p0));
  }
  return min;
}
// 押した所へ寄って拡大する(見ている向きはそのまま)
let zoomAnim = null;
function zoomTo(point, cellPx) {
  const dirV = camera.position.clone().sub(controls.target).normalize();
  const d0 = camera.position.distanceTo(point);
  const d1 = Math.max(3, d0 * Math.max(0.3, cellPx / ZOOM_CELL_PX));   // 一度に寄りすぎない
  zoomAnim = {
    t: 0, dur: 0.45,
    fromT: controls.target.clone(), toT: point.clone(),
    fromP: camera.position.clone(), toP: point.clone().addScaledVector(dirV, d1),
  };
}
function stepZoom(dt) {
  if (!zoomAnim) return;
  zoomAnim.t = Math.min(zoomAnim.dur, zoomAnim.t + dt);
  const k = zoomAnim.t / zoomAnim.dur, e = 1 - (1 - k) * (1 - k);
  controls.target.lerpVectors(zoomAnim.fromT, zoomAnim.toT, e);
  camera.position.lerpVectors(zoomAnim.fromP, zoomAnim.toP, e);
  if (k >= 1) zoomAnim = null;
}
function onTap(x, y) {
  const pk = pickArrow(x, y);
  if (!pk) return;
  if (pk.cellPx < MIN_CELL_PX) {
    zoomTo(pk.point, pk.cellPx);
    toast('寄りました。もう一度タップで飛ばします');
    return;
  }
  onTapArrow(pk.o);
}

// ---------- 1手戻す ----------
// 直前の1手(飛ばした / ぶつけてハートが減った)だけを取り消す
let lastAction = null;
function setUndo(a) { lastAction = a; const b = $('btn-undo'); if (b) b.disabled = !a; }
function undo() {
  const act = lastAction;
  if (!act) return;
  const o = arrowObjs[act.id];
  if (act.type === 'fly') {
    if (busyEnd) return;   // 最後の1本を飛ばした後(クリア)は戻さない
    for (const an of anims) if (an.o === o) anims.delete(an);
    o.gone = false; o.moving = false;
    o.a.cells.forEach((c) => (occ[c] = o.a.id));
    o.mat.opacity = 1;
    ribbonGeometry(buildPath(G.S, o.a.cells), 0, o.len, o.geo);
    world.add(o.mesh);
    remaining++; removedCount--; removedOrder.pop();
  } else {
    hearts = Math.min(levelConfig(save.level).lives, hearts + 1); misses = Math.max(0, misses - 1);
    o.wrong = false;
    if (busyEnd) { busyEnd = false; $('ov-fail').classList.remove('show'); }
  }
  arrowObjs.forEach((x) => { if (!x.gone) setIce(x); });
  setUndo(null);
  updateHud();
  toast('1手戻しました');
}

function onTapArrow(o) {
  if (!o || o.gone || o.moving || busyEnd) return;
  if (o.frozen) {
    // 凍っている:数字の本数だけほかを外すまで動かない。札を揺らして知らせる
    sfx.bonk();
    if (o.badge) { const b = o.badge; let k = 0; const base = b.scale.x; const iv = setInterval(() => { k++; b.scale.setScalar(base * (k % 2 ? 1.25 : 1)); if (k >= 4) { clearInterval(iv); b.scale.setScalar(base); } }, 70); }
    return;
  }
  foldHint();
  const S = G.S, a = o.a;
  const head = a.cells[a.cells.length - 1];
  const tr = trace(S, head, a.dir, G.edgesMark, occ, new Set(a.cells));
  const pathCells = a.cells.concat(tr.steps.map((s) => s.id));
  const path = buildPath(S, pathCells);

  if (tr.ok) {
    tr.endCell = pathCells[pathCells.length - 1];
    appendFlight(S, path, tr);
    a.cells.forEach((c) => (occ[c] = -1));
    o.gone = true; o.moving = true;
    remaining--; removedCount++; removedOrder.push(a.id);
    setUndo({ type: 'fly', id: a.id });
    arrowObjs.forEach((x) => { if (!x.gone && x.frozen) setIce(x); });
    sfx.fly();
    updateHud();
    animate(o, path, (t) => 22 * t + 30 * t * t, 1.4, () => { world.remove(o.mesh); });
    if (remaining === 0) { busyEnd = true; setTimeout(onClear, 750); }
  } else {
    // ぶつかる:ぶつかる手前まで進んで戻る
    // 一度まちがえた矢印(赤)をもう一度触っても、ハートは減らさない
    o.moving = true;
    sfx.bonk();
    const first = !o.wrong;
    if (first) { hearts--; misses++; flashWrong(); setUndo({ type: 'miss', id: a.id }); }
    o.wrong = true;
    updateHud();
    const stopAt = path.cellArc[path.cellArc.length - 1] - o.len + 0.38;
    o.mat.color.setHex(COLORS.wrong);
    const dur = 0.18 + stopAt * 0.03;
    animate(o, path, (t) => {
      const k = t / dur;
      return k < 0.5 ? stopAt * easeOut(k * 2) : stopAt * (1 - easeIn((k - 0.5) * 2));
    }, dur, () => {
      o.moving = false;
    });
    if (first && hearts <= 0) { busyEnd = true; setTimeout(onFail, 700); }
  }
}
const easeOut = (x) => 1 - (1 - x) * (1 - x);
const easeIn = (x) => x * x;

function animate(o, path, offsetAt, duration, done) {
  anims.add({ o, path, offsetAt, duration, done, t: 0 });
}

function stepAnims(dt) {
  for (const an of anims) {
    an.t = Math.min(an.duration, an.t + dt);
    const off = an.offsetAt(an.t);
    ribbonGeometry(an.path, off, off + an.o.len, an.o.geo);
    if (an.o.gone) an.o.mat.opacity = Math.max(0, 1 - Math.max(0, an.t - an.duration * 0.55) / (an.duration * 0.45));
    if (an.t >= an.duration) { anims.delete(an); an.done(); }
  }
}

// ---------- 長押しで飛ぶ道を見る ----------
// 押さえている間だけ、その矢印が飛ぶ道を線で見せる。立体の裏へ回る所も透かして描く。
// 抜けられるなら緑、ぶつかるなら赤い道と、ぶつかる相手を黄色で示す。ハートは減らない。
const PREVIEW = { ok: 0x16a34a, ng: 0xe11d48, blocker: 0xf59e0b };
let preview = null;
function showPreview(x, y) {
  if (!G || busyEnd) return false;
  const pk = pickArrow(x, y);
  if (!pk || pk.o.gone || pk.o.moving) return false;
  const o = pk.o, S = G.S, a = o.a;
  if (o.frozen) { toast(`凍っています。あと${a.ice - removedCount}本ほかを外すと動けます`); return true; }
  const head = a.cells[a.cells.length - 1];
  const tr = trace(S, head, a.dir, G.edgesMark, occ, new Set(a.cells));
  const cells = [head, ...tr.steps.map((st) => st.id)];
  if (tr.blockedAt !== undefined) cells.push(tr.blockedAt);
  const path = buildPath(S, cells);
  let end = path.total;
  if (tr.ok) { tr.endCell = cells[cells.length - 1]; appendFlight(S, path, tr); end = path.total - 60 + 2.5; }
  const geo = new THREE.BufferGeometry();
  const mat = new THREE.MeshBasicMaterial({ color: tr.ok ? PREVIEW.ok : PREVIEW.ng, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 10;
  if (end > 0.01) { ribbonGeometry(path, 0, end, geo); world.add(mesh); }
  const blocker = tr.blockedBy !== undefined ? arrowObjs[tr.blockedBy] : null;
  if (blocker) blocker.mat.color.setHex(PREVIEW.blocker);
  preview = { mesh, geo, mat, blocker };
  toast(tr.ok ? '飛ばせます(緑の道)' : blocker ? '黄色の矢印にぶつかります' : '壁に当たって出られません');
  return true;
}
function hidePreview() {
  if (!preview) return;
  world.remove(preview.mesh); preview.geo.dispose(); preview.mat.dispose();
  if (preview.blocker && !preview.blocker.gone) preview.blocker.mat.color.setHex(baseColor(preview.blocker));
  preview = null;
}

// タップと回転と長押しの区別
let down = null, activePointers = 0;
const LONG_MS = 420;
canvas.addEventListener('pointerdown', (e) => {
  unlockAudio();
  stopIntro();
  if (hintIsName) foldHint();
  zoomAnim = null;
  activePointers++;
  if (down && down.timer) clearTimeout(down.timer);
  down = activePointers === 1 ? { x: e.clientX, y: e.clientY, t: performance.now(), long: false } : null;
  if (down) {
    const d = down;
    d.timer = setTimeout(() => { d.timer = null; if (down === d && activePointers === 1) d.long = showPreview(d.x, d.y); }, LONG_MS);
  }
});
window.addEventListener('pointermove', (e) => {
  if (!down || down.long || !down.timer) return;
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 10) { clearTimeout(down.timer); down.timer = null; }
});
window.addEventListener('pointerup', (e) => {
  activePointers = Math.max(0, activePointers - 1);
  if (!down) return;
  if (down.timer) clearTimeout(down.timer);
  const wasLong = down.long;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  const dt = performance.now() - down.t;
  down = null;
  if (wasLong) { hidePreview(); return; }
  if (moved < 10 && dt < LONG_MS && e.target === canvas) onTap(e.clientX, e.clientY);
});
window.addEventListener('pointercancel', () => {
  activePointers = Math.max(0, activePointers - 1);
  if (down && down.timer) clearTimeout(down.timer);
  down = null; hidePreview();
});
document.addEventListener('gesturestart', (e) => e.preventDefault());

// ---------- 画面(HUD・ダイアログ) ----------
const $ = (id) => document.getElementById(id);
function updateHud() {
  const cfgNow = levelConfig(save.level);
  $('level').innerHTML = `Level ${save.level}` + (cfgNow.label ? ` <span class="rank rank-${cfgNow.tier}">${cfgNow.label}</span>` : '');
  const max = cfgNow.lives;
  $('hearts').innerHTML = Array.from({ length: max }, (_, i) =>
    `<span class="heart ${i < hearts ? 'on' : 'off'}">♥</span>`).join('');
  $('count').textContent = remaining;
}

function flashWrong() {
  document.body.classList.remove('wrong');
  void document.body.offsetWidth;
  document.body.classList.add('wrong');
}

function hideOverlays() { document.querySelectorAll('.overlay').forEach((el) => el.classList.remove('show')); }

function onClear() {
  clearProgress();
  if (misses === 0) { perfect(); return; }
  sfx.clear();
  showClearCard();
}
function showClearCard() {
  const isLast = save.level >= MAX_LEVEL;
  save.maxLevel = Math.min(MAX_LEVEL, Math.max(save.maxLevel, save.level + 1));
  persist();
  $('clear-perfect').hidden = misses !== 0;
  $('clear-level').textContent = isLast ? `全${MAX_LEVEL}レベル クリア` : `Level ${save.level} クリア`;
  $('btn-next').textContent = isLast ? 'レベル1から遊ぶ' : '次のレベルへ';
  $('ov-clear').classList.add('show');
}
function onFail() {
  if (hearts > 0) { busyEnd = false; return; }   // 待つ間に「1手戻す」が押された
  sfx.fail();
  // 保存があるときは「保存した所から再開」を大きく先頭に、「最初から」は控えめにして押し間違えを防ぐ
  const p = savedProgress(save.level);
  $('btn-retry-saved').hidden = !p;
  if (p) $('btn-retry-saved').textContent = `保存した所から再開(残り${G.arrows.length - p.removed.length}本)`;
  $('btn-retry').className = p ? 'secondary' : 'primary';
  // 最後にぶつけた1手を取り消して、そのまま続けられる
  const canUndo = lastAction && lastAction.type === 'miss';
  $('btn-fail-undo').hidden = !canUndo;
  if (canUndo) { $('btn-retry-saved').className = 'secondary'; $('btn-retry').className = 'secondary'; }
  else $('btn-retry-saved').className = 'primary';
  $('ov-fail').classList.add('show');
}

// 図形の名前と説明は、レベルを開いた最初だけ出す。
// 名前は盤面に触れた時点で、説明は1本目を動かした時点で畳む。どちらも時間がたてば自動で畳む
let hintTimer = 0, hintIsName = false;
function foldHint() { clearTimeout(hintTimer); $('hint').classList.remove('show'); }
// 印の説明(回り込む・曲がる・数字が0で動く)の開け閉め。開け閉めの状態は覚えておく
function showLegend() {
  const any = [...$('legend').children].some((e) => !e.hidden);
  const open = any && !!save.legendOpen;
  $('legend').hidden = !open;
  $('btn-legend').classList.toggle('plain', !any);
  $('btn-legend').setAttribute('aria-expanded', String(open));
}
$('btn-legend').addEventListener('click', () => { save.legendOpen = !save.legendOpen; persist(); showLegend(); });

function showLevelHint(cfg, first) {
  const el = $('hint');
  let text = '';
  if (cfg.artName) text = cfg.final ? `集大成【${cfg.label}】\n${cfg.artName}` : cfg.artName;
  else if (cfg.final) text = `集大成【${cfg.label}】`;
  else if (cfg.level <= 2) text = 'タップで矢印が飛ぶ。ドラッグで回転。ぶつかるとハートが減る';
  else {
    const parts = [];
    if (cfg.blue && !save.seenBlue) { parts.push('青い角:矢印は角を回り込んで進む'); save.seenBlue = true; }
    if (cfg.ice && !save.seenIce) { parts.push('数字の線は凍っている。ほかを1本外すごとに数字が減り、0で動ける'); save.seenIce = true; }
    if (cfg.turn && !save.seenTurn) { parts.push('オレンジの丸:飛ぶ道がその向きに曲がる'); save.seenTurn = true; }
    text = parts.join('\n');
  }
  persist();
  foldHint();
  if (text && first) {
    el.textContent = text; el.classList.add('show');
    hintIsName = !!cfg.artName || cfg.final;
    hintTimer = setTimeout(foldHint, hintIsName ? 5000 : 12000);
  }
  $('legend-name').hidden = !cfg.artName;
  $('legend-name').textContent = cfg.artName || '';
  $('legend-blue').hidden = !cfg.blue;
  $('legend-turn').hidden = !cfg.turn;
  $('legend-ice').hidden = !G.arrows.some((a) => a.ice !== undefined);
  showLegend();
}

$('btn-next').addEventListener('click', () => { stopFireworks(); loadLevel(save.level >= MAX_LEVEL ? 1 : save.level + 1, { intro: true, ask: true }); });
$('btn-retry').addEventListener('click', () => loadLevel(save.level));
$('btn-retry-saved').addEventListener('click', () => loadLevel(save.level, { resume: true }));
$('btn-restart').addEventListener('click', () => {
  if (busyEnd) return;
  $('restart-text').textContent = removedCount > 0 ? `ここまでに飛ばした${removedCount}本が、すべて元に戻ります` : 'このレベルを始めの状態に戻します';
  $('ov-restart').classList.add('show');
});
$('btn-restart-no').addEventListener('click', () => $('ov-restart').classList.remove('show'));
$('btn-restart-yes').addEventListener('click', () => loadLevel(save.level));
$('btn-save').addEventListener('click', saveProgress);
$('btn-undo').addEventListener('click', undo);
$('btn-fail-undo').addEventListener('click', undo);
$('btn-resume').addEventListener('click', () => loadLevel(save.level, { resume: true }));
$('btn-fresh').addEventListener('click', () => { $('ov-resume').classList.remove('show'); startIntro(); });
$('btn-view').addEventListener('click', resetView);

// 設定
$('btn-settings').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', () => $('ov-settings').classList.remove('show'));
let pickLevel = 1;
function openSettings() {
  $('set-sound').checked = save.sound;
  $('set-bg').checked = save.bg !== 'blue';
  pickLevel = save.level;
  $('pick-level').textContent = pickLevel;
  $('max-level').textContent = save.maxLevel;
  showSyncState();
  $('ov-settings').classList.add('show');
}
$('set-sound').addEventListener('change', (e) => { save.sound = e.target.checked; setSound(save.sound); persist(); });
$('set-bg').addEventListener('change', (e) => { save.bg = e.target.checked ? 'white' : 'blue'; applyBg(); persist(); });
$('lv-minus').addEventListener('click', () => { pickLevel = Math.max(1, pickLevel - 1); $('pick-level').textContent = pickLevel; });
$('lv-plus').addEventListener('click', () => { pickLevel = Math.min(save.maxLevel, pickLevel + 1); $('pick-level').textContent = pickLevel; });
$('lv-go').addEventListener('click', () => { $('ov-settings').classList.remove('show'); loadLevel(pickLevel, { intro: true, ask: true }); });
$('btn-sync').addEventListener('click', async () => {
  const pass = prompt('ほかの端末と同じ合言葉を入れると、記録がそろいます(到達レベルは一番進んだ端末に合わせます)。空欄で「OK」を押すと同期をやめます。', '');
  if (pass === null) return;
  if (!pass.trim()) {
    if (save.syncId && confirm('同期をやめます。この端末の記録は残ります。よろしいですか?')) { delete save.syncId; persist(); showSyncState(); }
    return;
  }
  save.syncId = await syncIdFrom(pass.trim());
  persist();
  syncState = 'そろえています…'; showSyncState();
  const changed = await pullSync(true);
  $('max-level').textContent = save.maxLevel;
  if (changed) { $('ov-settings').classList.remove('show'); loadLevel(save.level, { intro: true, ask: true }); toast(`ほかの端末に合わせて Level ${save.level} を開きました`); }
});
$('btn-reset-data').addEventListener('click', () => {
  if (!confirm('進行状況を消して、レベル1からやり直します。よろしいですか?')) return;
  localStorage.removeItem(STORE_KEY);
  location.reload();
});
// 「更新を確認」:公開中の版と比べ、新しければ古い保存分を捨てて最新版を読み込み直す
const UPDATE_FILES = [
  './', './index.html', './manifest.webmanifest', './css/style.css',
  './js/main.js', './js/game.js', './js/shapes.js', './js/audio.js', './js/version.js', './sw.js', './levels/boards.json',
];
async function applyUpdate(ver) {
  // 1. 端末に入っているオフライン用の仕組みと保存分をすべて外す
  if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
    await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
  }
  if ('caches' in window) {
    const keys = await caches.keys().catch(() => []);
    await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
  }
  // 2. ブラウザが覚えている古いファイルも、公開中のもので上書きする
  await Promise.all(UPDATE_FILES.map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
  // 3. 新しい版として開き直す(次に開いたときオフライン用の仕組みは自動で入り直す)
  location.replace(`./?v=${encodeURIComponent(ver)}&t=${Date.now()}`);
}
$('btn-update').addEventListener('click', async () => {
  const st = $('update-status');
  const btn = $('btn-update');
  btn.disabled = true;
  st.textContent = '確認中…';
  const live = await fetch(`./js/version.js?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const m = live.match(/APP_VERSION = '([^']+)'/);
  if (!m) { st.textContent = '確認できませんでした(電波を確認)'; btn.disabled = false; return; }
  if (m[1] === APP_VERSION) { st.textContent = '最新です'; btn.disabled = false; return; }
  st.textContent = `${m[1]} に更新しています…`;
  await applyUpdate(m[1]);
});
document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => $(b.dataset.open).classList.add('show')));
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $(b.dataset.close).classList.remove('show')));

$('app-version').textContent = `${APP_VERSION}(${BUILD_DATE})`;
$('changelog').innerHTML = CHANGELOG.map((c) =>
  `<div class="cl"><div class="cl-h">${c.version}<span>${c.date}</span></div><ul>${c.notes.map((n) => `<li>${n}</li>`).join('')}</ul></div>`).join('');

// ---------- パーフェクト(ノーミスでクリア):花火 ----------
const fw = { cv: $('fireworks'), ctx: null, parts: [], rockets: [], until: 0, raf: 0, last: 0 };
function perfect() {
  sfx.perfect();
  const el = $('perfect');
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  startFireworks(5.2);
  setTimeout(() => {
    el.classList.remove('show'); fw.cv.classList.add('fade'); showClearCard();
    setTimeout(stopFireworks, 700);
  }, 4600);
}
function startFireworks(sec) {
  const cv = fw.cv, dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  fw.ctx = cv.getContext('2d'); fw.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cv.classList.add('show');
  fw.parts = []; fw.rockets = [];
  fw.until = performance.now() + sec * 1000; fw.next = 0; fw.last = performance.now();
  cancelAnimationFrame(fw.raf);
  fw.raf = requestAnimationFrame(fwFrame);
}
function stopFireworks() { cancelAnimationFrame(fw.raf); fw.cv.classList.remove('show', 'fade'); $('perfect').classList.remove('show'); }
const FW_COLORS = ['#ff3b5c', '#ffd43b', '#4dabf7', '#69db7c', '#f783ac', '#ffa94d', '#ffffff', '#b197fc'];
function fwFrame(now) {
  const dt = Math.min(0.05, (now - fw.last) / 1000); fw.last = now;
  const W = innerWidth, H = innerHeight, x = fw.ctx;
  // 打ち上げ
  if (now < fw.until - 1500 && now >= fw.next) {
    const n = 1 + (Math.random() < 0.45 ? 1 : 0);
    for (let i = 0; i < n; i++) fw.rockets.push({ x: W * (0.12 + Math.random() * 0.76), y: H + 10, vy: -(H * (0.9 + Math.random() * 0.35)), ty: H * (0.12 + Math.random() * 0.38), c: FW_COLORS[(Math.random() * FW_COLORS.length) | 0] });
    fw.next = now + 180 + Math.random() * 200;
  }
  x.globalCompositeOperation = 'destination-out';
  x.fillStyle = 'rgba(0,0,0,0.22)'; x.fillRect(0, 0, W, H);
  x.globalCompositeOperation = 'lighter';
  for (const r of fw.rockets) {
    r.y += r.vy * dt; r.vy *= 0.985;
    x.fillStyle = '#fff3bf'; x.beginPath(); x.arc(r.x, r.y, 2.4, 0, 7); x.fill();
    if (r.y <= r.ty) {
      r.done = true; sfx.boom();
      const big = Math.random() < 0.35, cnt = big ? 140 : 90, sp = (big ? 330 : 240) * (0.8 + Math.random() * 0.4);
      const c2 = FW_COLORS[(Math.random() * FW_COLORS.length) | 0];
      for (let i = 0; i < cnt; i++) {
        const a = Math.random() * Math.PI * 2, v = sp * (0.35 + Math.random() * 0.65);
        fw.parts.push({ x: r.x, y: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1.3 + Math.random() * 0.9, age: 0, c: Math.random() < 0.7 ? r.c : c2, s: big ? 2.6 : 2.1 });
      }
    }
  }
  fw.rockets = fw.rockets.filter((r) => !r.done);
  for (const p of fw.parts) {
    p.age += dt; p.vx *= 0.975; p.vy = p.vy * 0.975 + 160 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    const k = 1 - p.age / p.life;
    if (k <= 0) continue;
    x.globalAlpha = Math.min(1, k * 1.4) * (0.75 + Math.random() * 0.25);
    x.fillStyle = p.c; x.beginPath(); x.arc(p.x, p.y, p.s * (0.6 + k * 0.6), 0, 7); x.fill();
  }
  x.globalAlpha = 1;
  fw.parts = fw.parts.filter((p) => p.age < p.life);
  if (now < fw.until || fw.parts.length || fw.rockets.length) fw.raf = requestAnimationFrame(fwFrame);
  else fw.cv.classList.remove('show');
}

// ---------- 画面サイズ ----------
let lastW = 0;
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  const widthChanged = w !== lastW; lastW = w;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  controls.handleResize();
  if (G && widthChanged) {
    const d = camera.position.length();
    const want = fitDistance();
    if (Math.abs(d - want) / want > 0.02) camera.position.setLength(want);
  }
}
window.addEventListener('resize', resize);

// ---------- ループ ----------
let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  stepZoom(dt);
  if (!intro) controls.update();
  stepIntro(dt);
  const cd = camera.position.length();
  scene.fog.near = Math.max(0.1, cd - fitRadius * 0.15);
  scene.fog.far = cd + fitRadius * 2.4;
  stepAnims(dt);
  renderer.render(scene, camera);
});

resize();
// 盤面と、ほかの端末の記録を待ってから始める(記録は電波がなければ4秒であきらめる)
Promise.all([
  fetch('./levels/boards.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  pullSync(true),
]).then(([b]) => { BOARDS = b; loadLevel(save.level, { intro: true, ask: true }); });

// ---------- オフライン対応 ----------
// 手元の確認用サーバー(localhost)では古い版が残らないよう登録しない
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register(`./sw.js?v=${APP_VERSION}`, { updateViaCache: 'none' }).catch(() => {});
  // 新しい仕組みに入れ替わったら、一度だけ読み直して新しい版を表示する
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    location.reload();
  });
}

// 動作確認用
window.__game = { perfect, saveProgress, get misses() { return misses; }, pivot, loadLevel, get G() { return G; }, get occ() { return occ; }, onTapArrow, arrowObjs: () => arrowObjs, camera, world };
