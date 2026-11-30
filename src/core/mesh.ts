// SDF → 삼각형 메시. 서피스 네츠(surface nets) 방식입니다.
//  - 격자 칸마다 부호가 바뀌면 칸 안에 정점 하나를 둡니다(부호가 바뀌는 모서리 교차점들의 평균).
//  - 부호가 바뀌는 격자 모서리마다, 그 모서리를 둘러싼 네 칸의 정점으로 사각형(삼각형 2개)을 만듭니다.
// 거친 격자에서 표면 근처 블록만 골라 촘촘히 재서 계산을 줄입니다.
// 마칭 큐브와 같은 역할이고, 정점이 칸마다 하나라 웨이트 계산 정점 수가 적습니다.
import type { Vec3 } from './math.ts';
import { type PreparedPart, sceneDistance } from './parts.ts';

export interface Mesh {
  positions: Float32Array; // xyz
  normals: Float32Array;   // xyz
  indices: Uint32Array;
}

export interface MeshOptions {
  cell: number;      // 격자 한 칸(m)
  margin?: number;   // 상자 여유(m)
}

/**
 * 표면 근처 블록(8×8×8 칸)만 저장하는 성긴 격자로 뽑습니다. 손가락 틈을 살릴 만큼 촘촘한 격자(키 × 0.0024 안팎)도
 * 몸 전체를 다 저장하지 않고 다룰 수 있습니다. 같은 입력이면 같은 순서로 같은 메시가 나옵니다.
 */
export function extractMesh(pps: PreparedPart[], opt: MeshOptions): Mesh {
  const h = opt.cell;
  const lo: Vec3 = [1e9, 1e9, 1e9];
  const hi: Vec3 = [-1e9, -1e9, -1e9];
  const margin = opt.margin ?? 2 * h;
  for (const pp of pps) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], pp.bound.center[a] - pp.bound.radius - margin);
    hi[a] = Math.max(hi[a], pp.bound.center[a] + pp.bound.radius + margin);
  }
  const nx = Math.ceil((hi[0] - lo[0]) / h) + 1;
  const ny = Math.ceil((hi[1] - lo[1]) / h) + 1;
  const nz = Math.ceil((hi[2] - lo[2]) / h) + 1;
  const B = 8;
  const bx = Math.ceil(nx / B), by = Math.ceil(ny / B), bz = Math.ceil(nz / B);
  const P = (i: number, j: number, k: number): Vec3 => [lo[0] + i * h, lo[1] + j * h, lo[2] + k * h];
  const blocks = new Map<number, Float32Array>();
  const bkey = (a: number, b: number, c: number) => a + bx * (b + by * c);
  const reach = Math.sqrt(3) * (B / 2) * h + 2 * h;
  for (let c = 0; c < bz; c++) for (let b = 0; b < by; b++) for (let a = 0; a < bx; a++) {
    const dc = sceneDistance(pps, P(a * B + B / 2, b * B + B / 2, c * B + B / 2));
    if (Math.abs(dc) > reach) continue;
    const arr = new Float32Array(B * B * B);
    for (let k = 0; k < B; k++) for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) {
      arr[i + B * (j + B * k)] = sceneDistance(pps, P(a * B + i, b * B + j, c * B + k));
    }
    blocks.set(bkey(a, b, c), arr);
  }
  const extra = new Map<number, number>();
  const val = (i: number, j: number, k: number): number => {
    const arr = blocks.get(bkey(Math.floor(i / B), Math.floor(j / B), Math.floor(k / B)));
    if (arr) return arr[(i % B) + B * ((j % B) + B * (k % B))];
    const key = i + nx * (j + ny * k);
    let v = extra.get(key);
    if (v === undefined) { v = sceneDistance(pps, P(i, j, k)); extra.set(key, v); }
    return v;
  };

  const pos: number[] = [];
  const cellVert = new Map<number, number>();
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cv = new Float64Array(8);
  /** 칸 (i,j,k)의 정점 번호. 부호가 바뀌지 않는 칸이면 -1 */
  const cellVertex = (i: number, j: number, k: number): number => {
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return -1;
    const key = i + nx * (j + ny * k);
    const got = cellVert.get(key);
    if (got !== undefined) return got;
    let inside = 0;
    for (let c = 0; c < 8; c++) {
      cv[c] = val(i + corners[c][0], j + corners[c][1], k + corners[c][2]);
      if (cv[c] < 0) inside++;
    }
    if (inside === 0 || inside === 8) { cellVert.set(key, -1); return -1; }
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of edges) {
      const va = cv[a], vb = cv[b];
      if ((va < 0) === (vb < 0)) continue;
      const t = va / (va - vb);
      sx += corners[a][0] + (corners[b][0] - corners[a][0]) * t;
      sy += corners[a][1] + (corners[b][1] - corners[a][1]) * t;
      sz += corners[a][2] + (corners[b][2] - corners[a][2]) * t;
      cnt++;
    }
    const v = pos.length / 3;
    pos.push(lo[0] + (i + sx / cnt) * h, lo[1] + (j + sy / cnt) * h, lo[2] + (k + sz / cnt) * h);
    cellVert.set(key, v);
    return v;
  };

  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c);
    else idx.push(a, b, c, a, c, d);
  };
  for (const [key, arr] of blocks) {
    const a = key % bx, b = Math.floor(key / bx) % by, c = Math.floor(key / (bx * by));
    for (let kk = 0; kk < B; kk++) for (let jj = 0; jj < B; jj++) for (let ii = 0; ii < B; ii++) {
      const i = a * B + ii, j = b * B + jj, k = c * B + kk;
      if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) continue;
      const in0 = arr[ii + B * (jj + B * kk)] < 0;
      if (in0 !== (val(i + 1, j, k) < 0)) quad(cellVertex(i, j - 1, k - 1), cellVertex(i, j, k - 1), cellVertex(i, j, k), cellVertex(i, j - 1, k), !in0);
      if (in0 !== (val(i, j + 1, k) < 0)) quad(cellVertex(i - 1, j, k - 1), cellVertex(i - 1, j, k), cellVertex(i, j, k), cellVertex(i, j, k - 1), !in0);
      if (in0 !== (val(i, j, k + 1) < 0)) quad(cellVertex(i - 1, j - 1, k), cellVertex(i, j - 1, k), cellVertex(i, j, k), cellVertex(i - 1, j, k), !in0);
    }
  }
  const positions = Float32Array.from(pos);
  const indices = Uint32Array.from(idx);
  return { positions, indices, normals: computeNormals(positions, indices) };
}

export function computeNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const n = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const o of [a, b, c]) { n[o] += nx; n[o + 1] += ny; n[o + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

/** 닫힌 메시의 부피(발산 정리). 바깥쪽이 앞면이면 양수입니다. */
export function meshVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    v += positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
      - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
      + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c]);
  }
  return v / 6;
}
