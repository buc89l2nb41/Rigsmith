// 면 줄이기: 모서리 합치기(QEM, 오차 사차식).
// 각 정점에 "이웃 면들의 평면까지 거리 제곱 합"을 재는 사차식을 두고, 모서리를 합칠 때 생기는 오차가 가장 작은 것부터 합칩니다.
// - 정점마다 중요도(importance)를 곱해 손가락처럼 가는 곳은 덜 줄입니다.
// - 면이 뒤집히거나, 메시가 갈라지는 모서리(링크 조건 위반)는 합치지 않습니다.
// 같은 입력이면 같은 결과가 나오도록 비용이 같을 때는 모서리 번호로 순서를 정합니다.
import { computeNormals, type Mesh } from './mesh.ts';

type Q = Float64Array; // 10개: a², ab, ac, ad, b², bc, bd, c², cd, d²

function planeQuadric(q: Q, a: number, b: number, c: number, d: number, w: number) {
  q[0] += w * a * a; q[1] += w * a * b; q[2] += w * a * c; q[3] += w * a * d;
  q[4] += w * b * b; q[5] += w * b * c; q[6] += w * b * d;
  q[7] += w * c * c; q[8] += w * c * d; q[9] += w * d * d;
}

function qError(q: ArrayLike<number>, x: number, y: number, z: number): number {
  return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x
    + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y
    + q[7] * z * z + 2 * q[8] * z + q[9];
}

/** 사차식을 최소로 만드는 점. 행렬이 특이하면 null */
function qOptimal(q: ArrayLike<number>): [number, number, number] | null {
  const a = q[0], b = q[1], c = q[2], e = q[4], f = q[5], i = q[7];
  const det = a * (e * i - f * f) - b * (b * i - f * c) + c * (b * f - e * c);
  if (Math.abs(det) < 1e-12) return null;
  const r0 = -q[3], r1 = -q[6], r2 = -q[8];
  const x = (r0 * (e * i - f * f) - b * (r1 * i - f * r2) + c * (r1 * f - e * r2)) / det;
  const y = (a * (r1 * i - f * r2) - r0 * (b * i - f * c) + c * (b * r2 - r1 * c)) / det;
  const z = (a * (e * r2 - r1 * f) - b * (b * r2 - r1 * c) + r0 * (b * f - e * c)) / det;
  return [x, y, z];
}

class Heap {
  private cost: number[] = [];
  private id: number[] = [];
  private ver: number[] = [];
  get size() { return this.cost.length; }
  push(c: number, i: number, v: number) {
    this.cost.push(c); this.id.push(i); this.ver.push(v);
    let k = this.cost.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.less(p, k)) break;
      this.swap(p, k); k = p;
    }
  }
  pop(): [number, number, number] {
    const out: [number, number, number] = [this.cost[0], this.id[0], this.ver[0]];
    const lc = this.cost.pop()!, li = this.id.pop()!, lv = this.ver.pop()!;
    if (this.cost.length) {
      this.cost[0] = lc; this.id[0] = li; this.ver[0] = lv;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < this.cost.length && this.less(l, m)) m = l;
        if (r < this.cost.length && this.less(r, m)) m = r;
        if (m === k) break;
        this.swap(m, k); k = m;
      }
    }
    return out;
  }
  private less(a: number, b: number) { return this.cost[a] < this.cost[b] || (this.cost[a] === this.cost[b] && this.id[a] < this.id[b]); }
  private swap(a: number, b: number) {
    [this.cost[a], this.cost[b]] = [this.cost[b], this.cost[a]];
    [this.id[a], this.id[b]] = [this.id[b], this.id[a]];
    [this.ver[a], this.ver[b]] = [this.ver[b], this.ver[a]];
  }
}

export interface DecimateOptions {
  targetTriangles: number;
  /** 정점마다 오차에 곱할 값(1 = 보통, 클수록 덜 줄임) */
  importance?: Float32Array;
}

export function decimate(mesh: Mesh, opt: DecimateOptions): Mesh {
  const P = Float64Array.from(mesh.positions);
  const nV = P.length / 3;
  const F = Int32Array.from(mesh.indices);
  const nF = F.length / 3;
  const faceAlive = new Uint8Array(nF).fill(1);
  const vertAlive = new Uint8Array(nV).fill(1);
  const imp = opt.importance ?? new Float32Array(nV).fill(1);
  // 정점 → 면 목록
  const vf: number[][] = Array.from({ length: nV }, () => []);
  for (let f = 0; f < nF; f++) for (let k = 0; k < 3; k++) vf[F[f * 3 + k]].push(f);
  // 사차식
  const Qs = new Float64Array(nV * 10);
  for (let f = 0; f < nF; f++) {
    const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-18) continue;
    const area = len / 2;
    nx /= len; ny /= len; nz /= len;
    const d = -(nx * P[a * 3] + ny * P[a * 3 + 1] + nz * P[a * 3 + 2]);
    for (const v of [a, b, c]) planeQuadric(Qs.subarray(v * 10, v * 10 + 10), nx, ny, nz, d, area * imp[v]);
  }
  // 모서리 목록
  const edgeA: number[] = [];
  const edgeB: number[] = [];
  const seen = new Map<number, number>();
  for (let f = 0; f < nF; f++) for (let k = 0; k < 3; k++) {
    const a = F[f * 3 + k], b = F[f * 3 + ((k + 1) % 3)];
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const key = lo * nV + hi;
    if (!seen.has(key)) { seen.set(key, edgeA.length); edgeA.push(lo); edgeB.push(hi); }
  }
  const vertEdges: number[][] = Array.from({ length: nV }, () => []);
  edgeA.forEach((a, e) => { vertEdges[a].push(e); vertEdges[edgeB[e]].push(e); });
  const edgeVer = new Int32Array(edgeA.length);
  const edgeTarget = new Float64Array(edgeA.length * 3);
  const heap = new Heap();
  const qsum = new Float64Array(10);

  const evalEdge = (e: number) => {
    const a = edgeA[e], b = edgeB[e];
    for (let i = 0; i < 10; i++) qsum[i] = Qs[a * 10 + i] + Qs[b * 10 + i];
    let best = qOptimal(qsum);
    // 최적점이 두 끝점에서 너무 멀면(얇은 곳에서 튐) 끝점·가운데 중 고릅니다.
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2], bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2];
    const elen = Math.hypot(bx - ax, by - ay, bz - az);
    if (best && Math.hypot(best[0] - (ax + bx) / 2, best[1] - (ay + by) / 2, best[2] - (az + bz) / 2) > elen) best = null;
    let cost: number;
    if (best) cost = qError(qsum, best[0], best[1], best[2]);
    else {
      const cands: [number, number, number][] = [[ax, ay, az], [bx, by, bz], [(ax + bx) / 2, (ay + by) / 2, (az + bz) / 2]];
      cost = Infinity;
      for (const c of cands) { const e2 = qError(qsum, c[0], c[1], c[2]); if (e2 < cost) { cost = e2; best = c; } }
    }
    edgeTarget[e * 3] = best![0]; edgeTarget[e * 3 + 1] = best![1]; edgeTarget[e * 3 + 2] = best![2];
    edgeVer[e]++;
    heap.push(Math.max(0, cost), e, edgeVer[e]);
  };
  for (let e = 0; e < edgeA.length; e++) evalEdge(e);

  const neighbors = (v: number): Set<number> => {
    const s = new Set<number>();
    for (const f of vf[v]) if (faceAlive[f]) for (let k = 0; k < 3; k++) { const w = F[f * 3 + k]; if (w !== v) s.add(w); }
    return s;
  };
  // 모서리를 합쳐 a 하나로 만들 때 면이 뒤집히는지
  const flips = (a: number, b: number, nx: number, ny: number, nz: number): boolean => {
    for (const v of [a, b]) for (const f of vf[v]) {
      if (!faceAlive[f]) continue;
      const i0 = F[f * 3], i1 = F[f * 3 + 1], i2 = F[f * 3 + 2];
      if ((i0 === a || i1 === a || i2 === a) && (i0 === b || i1 === b || i2 === b)) continue; // 없어질 면
      const pt = (i: number): [number, number, number] => (i === a || i === b ? [nx, ny, nz] : [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
      const q0 = [P[i0 * 3], P[i0 * 3 + 1], P[i0 * 3 + 2]], q1 = [P[i1 * 3], P[i1 * 3 + 1], P[i1 * 3 + 2]], q2 = [P[i2 * 3], P[i2 * 3 + 1], P[i2 * 3 + 2]];
      const o = cross(sub(q1, q0), sub(q2, q0));
      const p0 = pt(i0), p1 = pt(i1), p2 = pt(i2);
      const n = cross(sub(p1, p0), sub(p2, p0));
      const lo = Math.hypot(o[0], o[1], o[2]), ln = Math.hypot(n[0], n[1], n[2]);
      if (ln < 1e-14) return true;
      if ((o[0] * n[0] + o[1] * n[1] + o[2] * n[2]) / (lo * ln + 1e-30) < 0.2) return true;
    }
    return false;
  };

  let alive = nF;
  while (alive > opt.targetTriangles && heap.size > 0) {
    const [, e, ver] = heap.pop();
    if (ver !== edgeVer[e]) continue;
    const a = edgeA[e], b = edgeB[e];
    if (!vertAlive[a] || !vertAlive[b] || a === b) continue;
    // 링크 조건: 두 끝점의 공통 이웃은 정확히 2개(닫힌 다양체 유지)
    const na = neighbors(a), nb = neighbors(b);
    if (!na.has(b)) continue;
    let common = 0;
    for (const x of na) if (nb.has(x)) common++;
    if (common !== 2) continue;
    const tx = edgeTarget[e * 3], ty = edgeTarget[e * 3 + 1], tz = edgeTarget[e * 3 + 2];
    if (flips(a, b, tx, ty, tz)) continue;
    // 합치기: b를 a로
    P[a * 3] = tx; P[a * 3 + 1] = ty; P[a * 3 + 2] = tz;
    for (let i = 0; i < 10; i++) Qs[a * 10 + i] += Qs[b * 10 + i];
    imp[a] = Math.max(imp[a], imp[b]);
    vertAlive[b] = 0;
    for (const f of vf[b]) {
      if (!faceAlive[f]) continue;
      const has = F[f * 3] === a || F[f * 3 + 1] === a || F[f * 3 + 2] === a;
      if (has) { faceAlive[f] = 0; alive--; continue; }
      for (let k = 0; k < 3; k++) if (F[f * 3 + k] === b) F[f * 3 + k] = a;
      vf[a].push(f);
    }
    vf[a] = vf[a].filter((f) => faceAlive[f]);
    for (const x of vertEdges[b]) {
      if (edgeA[x] === b) edgeA[x] = a; else edgeB[x] = a;
      if (edgeA[x] > edgeB[x]) { const t = edgeA[x]; edgeA[x] = edgeB[x]; edgeB[x] = t; }
      vertEdges[a].push(x);
    }
    vertEdges[a] = [...new Set(vertEdges[a])].filter((x) => edgeA[x] !== edgeB[x]);
    for (const x of vertEdges[a]) evalEdge(x);
  }
  // 정리: 살아 있는 정점만 새 번호로
  const remap = new Int32Array(nV).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let f = 0; f < nF; f++) {
    if (!faceAlive[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = F[f * 3 + k];
      if (remap[v] < 0) { remap[v] = pos.length / 3; pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); }
      idx.push(remap[v]);
    }
  }
  const positions = Float32Array.from(pos);
  const indices = Uint32Array.from(idx);
  return { positions, indices, normals: computeNormals(positions, indices) };
}

const sub = (a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: number[], b: number[]): [number, number, number] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** 연결된 덩어리 수(면을 공유 정점으로 이어 셈) */
export function countComponents(mesh: Mesh): number {
  const n = mesh.positions.length / 3;
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = find(I[t]), b = find(I[t + 1]), c = find(I[t + 2]);
    parent[b] = a; parent[find(c)] = a;
  }
  const roots = new Set<number>();
  for (let t = 0; t < I.length; t++) roots.add(find(I[t]));
  return roots.size;
}
