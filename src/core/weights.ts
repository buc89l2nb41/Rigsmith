// 웨이트: 정점이 각 본을 몇 %씩 따라갈지. 부품 SDF 거리에서 바로 구합니다.
//
// 식 (셰이더의 웨이트 보기·색 섞기도 같은 식입니다)
//   dmin = 모든 부품 거리 중 가장 작은 값 (그 점에 가장 가까운, 또는 가장 깊이 들어간 부품)
//   부품 j의 몫 = 1 - smoothstep(0, band_j, d_j - dmin)
//   본별로 몫을 더하고, 큰 순으로 4개만 남겨 합이 1이 되게 나눕니다.
// 부품 가운데는 다른 부품이 band보다 멀어서 자기 본 100%가 되고, 이음매 띠에서만 나뉩니다.
// band_j는 "부품 j의 웨이트가 바깥으로 얼마나 번지는지"입니다. 부모 쪽 band를 넓게, 자식 쪽을 좁게 둘 수 있습니다.
import { type Vec3, mat3TMulVec, v3 } from './math.ts';
import { mixPattern } from './pattern.ts';
import { type PreparedPart, partDistance } from './parts.ts';
import type { Skeleton } from './skeleton.ts';

export const MAX_INFLUENCES = 4;

/**
 * 관절 면: 경첩 관절(팔꿈치·무릎)에서 부모·자식 웨이트를 "가장 가까운 도형" 대신 관절 면으로 나눕니다.
 * 관절 중심을 지나고 부모 뼈 방향에 수직인 면을 넘어간 살은 자식을 따라갑니다.
 * 이렇게 하지 않으면 부모 도형의 둥근 끝(관절 너머로 튀어나온 부분)이 부모를 따라가서,
 * 굽혔을 때 그 끝이 세 번째 막대처럼 남습니다.
 */
export interface JointPlane { parent: number; child: number; center: Vec3; normal: Vec3; halfWidth: number }

export interface WeightPrep {
  pps: PreparedPart[];
  /** 부품 i가 붙은 본의 번호 */
  partBone: Int32Array;
  boneCount: number;
  planes: JointPlane[];
}

/** 팔꿈치·무릎의 관절 면. 면 양쪽으로 자식 도형 시작 반지름의 0.8배 폭에서 부드럽게 넘어갑니다. */
export function jointPlanes(sk: Skeleton, pps: PreparedPart[]): JointPlane[] {
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const out: JointPlane[] = [];
  for (const side of ['Left', 'Right']) {
    for (const [par, child] of [['UpperArm', 'LowerArm'], ['UpperLeg', 'LowerLeg']]) {
      const pi = idx.get(side + par), ci = idx.get(side + child);
      if (pi === undefined || ci === undefined) continue;
      const pb = sk.bones[pi], cb = sk.bones[ci];
      const part = pps.find((x) => x.part.bone === cb.name);
      const r0 = part ? part.part.size[1] : 0.04;
      out.push({ parent: pi, child: ci, center: cb.head, normal: v3.norm(v3.sub(pb.tail, pb.head)), halfWidth: 0.8 * r0 });
    }
  }
  return out;
}

/** sk를 주면 팔꿈치·무릎을 관절 면으로 나눕니다(내보내기·비교 메시·검사기). */
export function prepareWeights(pps: PreparedPart[], boneNames: string[], sk?: Skeleton): WeightPrep {
  const idx = new Map(boneNames.map((n, i) => [n, i]));
  const partBone = new Int32Array(pps.length);
  pps.forEach((pp, i) => {
    const b = idx.get(pp.part.bone);
    if (b === undefined) throw new Error(`부품 ${pp.part.id}의 본 ${pp.part.bone}이 없습니다.`);
    partBone[i] = b;
  });
  return { pps, partBone, boneCount: boneNames.length, planes: sk ? jointPlanes(sk, pps) : [] };
}

export interface VertexWeights {
  bones: number[];   // 길이 ≤ MAX_INFLUENCES, 웨이트 큰 순
  weights: number[]; // 합 = 1
  /** 가장 가까운 부품의 본 */
  ownerBone: number;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function weightsAt(w: WeightPrep, p: Vec3, scratch?: Float64Array): VertexWeights {
  const { pps } = w;
  const n = pps.length;
  const ds = scratch && scratch.length >= n ? scratch : new Float64Array(n);
  // 1차: 가장 가까운 부품
  let dmin = Infinity;
  let owner = -1;
  for (let i = 0; i < n; i++) {
    const pp = pps[i];
    const lb = v3.len(v3.sub(p, pp.bound.center)) - pp.bound.radius;
    if (lb > dmin) { ds[i] = NaN; continue; }
    const di = partDistance(pp, p);
    ds[i] = di;
    if (di < dmin) { dmin = di; owner = i; }
  }
  // 2차: 띠 안의 부품 몫
  const perBone = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const pp = pps[i];
    let di = ds[i];
    if (Number.isNaN(di)) {
      const lb = v3.len(v3.sub(p, pp.bound.center)) - pp.bound.radius;
      if (lb - dmin >= pp.band) continue;
      di = partDistance(pp, p);
    }
    const share = 1 - smoothstep(0, pp.band, di - dmin);
    if (share <= 0) continue;
    const b = w.partBone[i];
    perBone.set(b, (perBone.get(b) ?? 0) + share);
  }
  // 경첩 관절: 부모·자식 몫의 합은 그대로 두고, 나누는 비율만 관절 면 기준으로 바꿉니다.
  for (const pl of w.planes) {
    const wp = perBone.get(pl.parent) ?? 0;
    const wc = perBone.get(pl.child) ?? 0;
    const tot = wp + wc;
    if (tot <= 0) continue;
    const t = smoothstep(-pl.halfWidth, pl.halfWidth, v3.dot(v3.sub(p, pl.center), pl.normal));
    perBone.delete(pl.parent);
    perBone.delete(pl.child);
    if (tot * (1 - t) > 0) perBone.set(pl.parent, tot * (1 - t));
    if (tot * t > 0) perBone.set(pl.child, tot * t);
  }
  // 큰 순 정렬, 같은 값이면 본 번호 작은 순(결정성)
  const sorted = [...perBone.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_INFLUENCES);
  const sum = sorted.reduce((s, e) => s + e[1], 0);
  return {
    bones: sorted.map((e) => e[0]),
    weights: sorted.map((e) => e[1] / sum),
    ownerBone: owner >= 0 ? w.partBone[owner] : -1,
  };
}

/** 웨이트 새기 판정용: 두 본이 같은 줄기(한쪽이 다른 쪽의 조상)인지 */
export function lineageTable(sk: Skeleton): (a: number, b: number) => boolean {
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const ancestors = sk.bones.map(() => new Set<number>());
  sk.bones.forEach((b, i) => {
    for (let p = b.parent; p !== null; p = sk.bones[idx.get(p)!].parent) ancestors[i].add(idx.get(p)!);
  });
  // 같은 점에서 갈라지는 형제 본(가지 틀의 갈래)은 갈래 자리에서 웨이트가 섞이는 것이 정상이라 같은 줄로 봅니다.
  const fork = (a: number, b: number) => {
    const x = sk.bones[a], y = sk.bones[b];
    return x.parent !== null && x.parent === y.parent && Math.hypot(x.head[0] - y.head[0], x.head[1] - y.head[1], x.head[2] - y.head[2]) < 1e-6;
  };
  return (a, b) => a === b || ancestors[a].has(b) || ancestors[b].has(a) || fork(a, b);
}

export interface HelperTriple { parent: number; child: number; helper: number }

/** 뼈대의 관절 보조 본 목록(drive가 있는 본). */
export function helperTriples(sk: Skeleton): HelperTriple[] {
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const out: HelperTriple[] = [];
  sk.bones.forEach((b, i) => {
    if (!b.drive || b.parent === null) return;
    const child = idx.get(b.drive.source);
    const parent = idx.get(b.parent);
    if (child !== undefined && parent !== undefined) out.push({ parent, child, helper: i });
  });
  return out;
}

/**
 * 이음매 웨이트를 보조 본에 나눠 싣습니다.
 * 부모 P와 자식 C에 걸친 정점에서 s = wC / (wP + wC)라 하면(0 = 부모 쪽, 1 = 자식 쪽)
 *   H = sin²(πs),  P' = (s < 0.5 ? 1 - H : 0),  C' = (s > 0.5 ? 1 - H : 0)   (모두 wP + wC를 곱함)
 * (처음에는 꺾인 직선 식 H = 1 - |2s - 1|을 썼는데, s = 0.5에서 꺾여 팔꿈치 표면에 주름이 남았습니다.)
 * 이음매 한가운데 정점은 보조 본(절반 회전)에 100% 실려 관절 중심 쪽으로 끌려 들어가지 않습니다.
 * 한 이음매가 반각 이음매 두 개로 나뉘는 셈입니다. 합은 그대로 1이고, 본이 5개가 되면 가장 작은 것을 버리고 다시 나눕니다.
 */
/**
 * 이음매 웨이트를 보조 본에 싣는 모양.
 * - 'peak': 가운데 정점은 보조 본 100%(H = sin²πs). 부피는 가장 잘 지키지만 가운데가 따로 도는 막대처럼 보입니다.
 * - 'spread': 부모·보조·자식에 고르게 나눔(P = (1-s)², H = 2s(1-s), C = s²). 한 번의 매끄러운 굽힘에 가깝습니다.
 */
export type HelperShape = 'peak' | 'spread';
export const helperOptions: { shape: HelperShape } = { shape: 'spread' };

export function applyJointHelpers(vw: VertexWeights, triples: HelperTriple[], shape: HelperShape = helperOptions.shape): VertexWeights {
  const m = new Map<number, number>();
  vw.bones.forEach((b, i) => m.set(b, vw.weights[i]));
  for (const t of triples) {
    const wp = m.get(t.parent) ?? 0;
    const wc = m.get(t.child) ?? 0;
    if (wp <= 0 || wc <= 0) continue;
    const tot = wp + wc;
    const s = wc / tot;
    m.delete(t.parent);
    m.delete(t.child);
    // 보조 본 몫 H = sin²(πs): 가운데(s = 0.5)에서 1, 양 끝에서 0이고 어디서도 꺾이지 않습니다(1차 미분 연속).
    // 남은 1 - H는 s < 0.5이면 부모, s > 0.5이면 자식이 가집니다. s = 0.5에서 1 - H = 0이라 이어집니다.
    let np: number, nh: number, nc: number;
    if (shape === 'spread') {
      np = tot * (1 - s) * (1 - s);
      nh = tot * 2 * s * (1 - s);
      nc = tot * s * s;
    } else {
      const hh = Math.sin(Math.PI * s) ** 2;
      np = s < 0.5 ? tot * (1 - hh) : 0;
      nh = tot * hh;
      nc = s > 0.5 ? tot * (1 - hh) : 0;
    }
    if (np > 0) m.set(t.parent, np);
    if (nh > 0) m.set(t.helper, (m.get(t.helper) ?? 0) + nh);
    if (nc > 0) m.set(t.child, nc);
  }
  const sorted = [...m.entries()].filter((e) => e[1] > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, MAX_INFLUENCES);
  const sum = sorted.reduce((a, e) => a + e[1], 0);
  return { bones: sorted.map((e) => e[0]), weights: sorted.map((e) => e[1] / sum), ownerBone: vw.ownerBone };
}

/** 정점 색: 웨이트와 같은 몫으로 부품 색을 섞습니다(셰이더 bodyColorWeight와 같은 식). */
export function colorAt(pps: PreparedPart[], p: Vec3): Vec3 {
  let dmin = Infinity;
  const ds = new Float64Array(pps.length).fill(NaN);
  for (let i = 0; i < pps.length; i++) {
    const lb = v3.len(v3.sub(p, pps[i].bound.center)) - pps[i].bound.radius;
    if (lb > dmin) continue;
    ds[i] = partDistance(pps[i], p);
    dmin = Math.min(dmin, ds[i]);
  }
  let r = 0, g = 0, b = 0, sum = 0;
  for (let i = 0; i < pps.length; i++) {
    const pp = pps[i];
    let di = ds[i];
    if (Number.isNaN(di)) {
      const lb = v3.len(v3.sub(p, pp.bound.center)) - pp.bound.radius;
      if (lb - dmin >= pp.band) continue;
      di = partDistance(pp, p);
    }
    const share = 1 - smoothstep(0, pp.band, di - dmin);
    if (share <= 0) continue;
    const col = pp.part.pattern ? mixPattern(pp.part.color, pp.part.pattern, mat3TMulVec(pp.rot, v3.sub(p, pp.part.position)), pp.part.size) : pp.part.color;
    r += share * col[0]; g += share * col[1]; b += share * col[2];
    sum += share;
  }
  return sum > 0 ? [r / sum, g / sum, b / sum] : [0.8, 0.8, 0.8];
}
