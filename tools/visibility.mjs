// 外から見えないマスを数える(柱の裏・狭いすき間の奥など)。
// マスの中心から面の外側へ光を400方向に飛ばし、立体に当たらず外へ抜けた割合を「見える度合い」とする。
// 見える度合いが 0.12 未満のマスは、どう回してものぞけない所として扱う。
import { DIRS } from '../js/game.js';
const N = 400, SPH = [];
for (let i = 0; i < N; i++) { const y = 1 - 2 * (i + 0.5) / N, r = Math.sqrt(1 - y * y), t = i * 2.399963; SPH.push([Math.cos(t) * r, y, Math.sin(t) * r]); }
export const HIDDEN_BELOW = 0.12;
export function visFrac(S, c) {
  const nv = DIRS[c.n]; const o = [c.p[0] + 0.5 + nv[0] * 0.52, c.p[1] + 0.5 + nv[1] * 0.52, c.p[2] + 0.5 + nv[2] * 0.52];
  let tot = 0, ok = 0; const [mx, my, mz] = S.size;
  for (const d of SPH) {
    if (d[0] * nv[0] + d[1] * nv[1] + d[2] * nv[2] < 0.15) continue; tot++;
    let x = o[0], y = o[1], z = o[2], hit = false;
    for (let s = 0; s < 400; s++) {
      x += d[0] * 0.3; y += d[1] * 0.3; z += d[2] * 0.3;
      if (x < 0 || y < 0 || z < 0 || x > mx || y > my || z > mz) break;
      if (S.solid(Math.floor(x), Math.floor(y), Math.floor(z))) { hit = true; break; }
    }
    if (!hit) ok++;
  }
  return ok / tot;
}
export const hiddenCount = (S) => S.cells.reduce((t, c) => t + (visFrac(S, c) < HIDDEN_BELOW ? 1 : 0), 0);
