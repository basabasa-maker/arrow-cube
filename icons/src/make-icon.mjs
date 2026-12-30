import { generate, DIRS } from '../../js/game.js';
const [,, N, seed, out, bg='#bccbe6', ink='#1f3a8a', sw='0'] = process.argv;
const n = +N;
const cfg = { boxes: [[0,0,0,n,n,n]], blue:0, gold:0, lives:3, maxLen: 8, minLen: 2, tangle: 0.8, keys: 4, seed: +seed };
let g = null, bestFill = -1;
for (let k = 0; k < 30; k++) { const gg = generate({ ...cfg, seed: +seed + k * 131 }); let fill = 0; for (const a of gg.arrows) for (const c of a.cells) if ([0,2,4].includes(gg.S.cells[c].n)) fill++; if (fill > bestFill) { bestFill = fill; g = gg; } }
console.error('visible fill', (bestFill / (g.S.cells.length/2) * 100).toFixed(1) + '%');
const S = 760 / (n * Math.sqrt(3)) ; // 1マスの大きさ
const cx = 512, cy = 512;
const c30 = Math.cos(Math.PI/6), s30 = 0.5;
// 立方体の中心を原点に
const proj = ([x,y,z]) => { x-=n/2; y-=n/2; z-=n/2; return [cx + (x - z)*c30*S, cy + (x + z)*s30*S - y*S]; };
const visible = new Set([0,2,4]); // +x,+y,+z
const center = (c) => { const d=DIRS[c.n]; return [c.p[0]+.5+d[0]*.5, c.p[1]+.5+d[1]*.5, c.p[2]+.5+d[2]*.5]; };
const add=(a,b,k=1)=>[a[0]+b[0]*k,a[1]+b[1]*k,a[2]+b[2]*k];
const f = (p) => p.map(v=>v.toFixed(1)).join(',');
let body = `<rect width="1024" height="1024" fill="${bg}"/>`;
// 面
const C=(x,y,z)=>proj([x,y,z]);
body += `<polygon points="${[C(0,n,0),C(n,n,0),C(n,n,n),C(0,n,n)].map(f).join(' ')}" fill="#ffffff"/>`;
body += `<polygon points="${[C(n,n,0),C(n,0,0),C(n,0,n),C(n,n,n)].map(f).join(' ')}" fill="#dfe6f4"/>`;
body += `<polygon points="${[C(0,n,n),C(n,n,n),C(n,0,n),C(0,0,n)].map(f).join(' ')}" fill="#eef2fa"/>`;
const W = 0.3, HW = 0.62, HL = 0.42;
for (const a of g.arrows) {
  // 点列(面の法線つき)
  const pts = [];
  for (let i=0;i<a.cells.length;i++){
    const A = g.S.cells[a.cells[i]];
    if (i>0){ const P=g.S.cells[a.cells[i-1]]; if (P.n!==A.n){ const same=P.p.every((v,k)=>v===A.p[k]); const dir= same? DIRS[A.n] : DIRS[A.n].map(v=>-v); pts.push({p:add(center(P),dir,.5), n:-1}); } }
    pts.push({p:center(A), n:A.n});
  }
  // 見える面の上だけ、続いている区間ごとに線を引く
  let run=[];
  const len3=(r)=>{let L=0;for(let i=1;i<r.length;i++)L+=Math.hypot(r[i][0]-r[i-1][0],r[i][1]-r[i-1][1],r[i][2]-r[i-1][2]);return L;};
  const flush=()=>{ if(run.length>1 && len3(run)>=0.9) body += `<polyline points="${run.map(q=>f(proj(q))).join(' ')}" fill="none" stroke="${ink}" stroke-width="${(W*S).toFixed(1)}" stroke-linejoin="miter" stroke-linecap="butt"/>`; run=[]; };
  for (let i=0;i<pts.length;i++){
    const q=pts[i];
    const vis = q.n===-1 ? (visible.has(pts[i-1]?.n) || visible.has(pts[i+1]?.n)) : visible.has(q.n);
    if (q.n!==-1 && !visible.has(q.n)) { flush(); continue; }
    if (q.n===-1 && !(visible.has(pts[i-1].n) && visible.has(pts[i+1].n))) { if(visible.has(pts[i-1].n)) run.push(q.p); flush(); if(visible.has(pts[i+1].n)) run.push(q.p); continue; }
    run.push(q.p);
  }
  flush();
  const H = g.S.cells[a.cells[a.cells.length-1]];
  if (visible.has(H.n)) {
    const d = DIRS[a.dir], nn = DIRS[H.n];
    const side=[d[1]*nn[2]-d[2]*nn[1], d[2]*nn[0]-d[0]*nn[2], d[0]*nn[1]-d[1]*nn[0]];
    const h=center(H);
    const tip=add(h,d,HL), l=add(h,side,HW/2), r=add(h,side,-HW/2);
    body += `<polygon points="${[l,r,tip].map(p=>f(proj(p))).join(' ')}" fill="${ink}"/>`;
  }
}
// 立方体の輪郭
if (sw!=='0') body += `<polygon points="${[C(0,n,0),C(n,n,0),C(n,0,0),C(n,0,n),C(0,0,n),C(0,n,n)].map(f).join(' ')}" fill="none" stroke="${ink}" stroke-width="${sw}" stroke-linejoin="round"/>`;
require_fs: {
  const fs = await import('fs');
  fs.writeFileSync(out, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${body}</svg>`);
}
console.log(out, g.arrows.length);
