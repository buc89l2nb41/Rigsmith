// 부품 4종의 SDF와 smooth-min. 셰이더(src/render/raymarch.glsl.ts)와 같은 식을 씁니다.
// 마칭 큐브, 웨이트 계산, 검사기가 이 TS 쪽을 씁니다.
import { type Mat3, type Quat, type Vec3, clamp, mat3MulVec, mat3TMulVec, mix, quatToMat3, v3 } from './math.ts';
import type { PartPattern } from './pattern.ts';
import { type ProfileSpec, profileLocalBound, sdProfile } from './profile.ts';

export type ShapeKind = 'capsule' | 'ellipsoid' | 'roundCone' | 'roundBox' | 'profile';
export const SHAPE_ID: Record<ShapeKind, number> = { capsule: 0, ellipsoid: 1, roundCone: 2, roundBox: 3, profile: 4 };

/**
 * 부품 하나. 위치·회전은 바인드 포즈의 월드 값입니다.
 * size 뜻 (로컬 축 기준, 길이 방향은 +Y):
 * - capsule:   [length, radius]           y=0 ~ y=length 선분
 * - ellipsoid: [rx, ry, rz]               원점 중심
 * - roundCone: [length, r0, r1]           y=0에서 r0, y=length에서 r1
 * - roundBox:  [hx, hy, hz, round]        원점 중심, 반 크기
 * - profile:   윤곽 껍질(profile.ts profileToSize). +Y 길이, +X 폭, +Z 위
 */
export interface Part {
  id: string;
  bone: string;
  shape: ShapeKind;
  position: Vec3;
  rotation: Quat;
  size: number[];
  color: Vec3; // 0~1 선형 색
  /** 둘째 색 무늬(pattern.ts) */
  pattern?: PartPattern;
  /** 로우폴리 부품별에서 고리 각 수. 있으면 고리를 이은 매끈한 조각(공유 정점, 부드러운 법선, 정점색)으로 만듭니다. */
  facets?: number;
  /** 윤곽 껍질 facets의 고리 줄 수(기본 조절점 수 × 2) */
  rows?: number;
  /** 윤곽 껍질의 원래 값(loft 곡선·세로 홈은 조각에서 이 값을 씁니다) */
  profile?: ProfileSpec;
  /** 앞서 쌓인 몸에 녹여 붙일 때의 smooth-min 반경(m). */
  k: number;
  /** 웨이트가 섞이는 띠의 폭(m). 생략하면 k와 같습니다. */
  weightBand?: number;
  /** 녹여 붙일 부모 부품의 번호(이 부품보다 앞). 없으면 앞서 쌓인 몸 전체에 붙습니다. */
  blendParent?: number;
}

export const MIN_K = 1e-4;

export function sdShapeLocal(shape: ShapeKind, q: Vec3, s: number[]): number {
  switch (shape) {
    case 'capsule': {
      const y = q[1] - clamp(q[1], 0, s[0]);
      return Math.hypot(q[0], y, q[2]) - s[1];
    }
    case 'ellipsoid': {
      const k0 = Math.hypot(q[0] / s[0], q[1] / s[1], q[2] / s[2]);
      const k1 = Math.hypot(q[0] / (s[0] * s[0]), q[1] / (s[1] * s[1]), q[2] / (s[2] * s[2]));
      return k1 === 0 ? -Math.min(s[0], s[1], s[2]) : (k0 * (k0 - 1)) / k1;
    }
    case 'roundCone': {
      const [h, r1, r2] = s;
      const b = (r1 - r2) / h;
      const a = Math.sqrt(Math.max(0, 1 - b * b));
      const qx = Math.hypot(q[0], q[2]);
      const qy = q[1];
      const kk = -b * qx + a * qy;
      if (kk < 0) return Math.hypot(qx, qy) - r1;
      if (kk > a * h) return Math.hypot(qx, qy - h) - r2;
      return qx * a + qy * b - r1;
    }
    case 'profile':
      return sdProfile(q, s);
    case 'roundBox': {
      const r = s[3];
      const wx = Math.abs(q[0]) - s[0] + r;
      const wy = Math.abs(q[1]) - s[1] + r;
      const wz = Math.abs(q[2]) - s[2] + r;
      return Math.hypot(Math.max(wx, 0), Math.max(wy, 0), Math.max(wz, 0)) + Math.min(Math.max(wx, Math.max(wy, wz)), 0) - r;
    }
  }
}

/** 부품을 감싸는 구(월드). 레이마칭에서 먼 부품을 건너뛸 때 씁니다. */
export function partBound(p: Part): { center: Vec3; radius: number } {
  const m = quatToMat3(p.rotation);
  const s = p.size;
  let localCenter: Vec3 = [0, 0, 0];
  let radius = 0;
  switch (p.shape) {
    case 'capsule':
      localCenter = [0, s[0] / 2, 0];
      radius = s[0] / 2 + s[1];
      break;
    case 'ellipsoid':
      radius = Math.max(s[0], s[1], s[2]);
      break;
    case 'roundCone':
      localCenter = [0, s[0] / 2, 0];
      radius = s[0] / 2 + Math.max(s[1], s[2]);
      break;
    case 'roundBox':
      radius = Math.hypot(s[0], s[1], s[2]);
      break;
    case 'profile': {
      const b = profileLocalBound(s);
      localCenter = b.center;
      radius = b.radius;
      break;
    }
  }
  return { center: v3.add(p.position, mat3MulVec(m, localCenter)), radius };
}

/** 부품 위치에서 가장 먼 곳까지의 어림 길이(m). 카메라 거리·몸 높이 어림에 씁니다. */
export function partExtent(p: Part): number {
  if (p.shape !== 'profile') return Math.max(...p.size.slice(0, 3));
  const b = partBound(p);
  return v3.len(v3.sub(b.center, p.position)) + b.radius;
}

export interface PreparedPart {
  part: Part;
  rot: Mat3;
  bound: { center: Vec3; radius: number };
  k: number;
  /** 웨이트 띠 폭 */
  band: number;
  /** 부모 부품 번호, 없으면 -1 */
  parent: number;
}

export function prepareParts(parts: Part[]): PreparedPart[] {
  return parts.map((part, i) => {
    const parent = part.blendParent ?? -1;
    if (parent >= i) throw new Error(`부품 ${part.id}의 부모 부품은 앞에 있어야 합니다.`);
    const k = Math.max(MIN_K, part.k);
    return { part, rot: quatToMat3(part.rotation), bound: partBound(part), k, band: Math.max(MIN_K, part.weightBand ?? k), parent };
  });
}

export function partDistance(pp: PreparedPart, p: Vec3): number {
  const q = mat3TMulVec(pp.rot, v3.sub(p, pp.part.position));
  return sdShapeLocal(pp.part.shape, q, pp.part.size);
}

export const smin = (a: number, b: number, k: number) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return mix(b, a, h) - k * h * (1 - h);
};

/**
 * 부품을 순서대로 쌓습니다(셰이더와 같은 식).
 * - 부모 부품이 있는 부품: 부모하고만 smooth-min으로 녹여 붙이고, 나머지 몸과는 그냥 합칩니다(min).
 *   그래서 서로 이웃한 손가락이나 양쪽 허벅지처럼 부모·자식이 아닌 부품은 녹아 붙지 않습니다.
 * - 부모 부품이 없는 부품: 앞서 쌓인 몸 전체와 smooth-min으로 붙습니다.
 * smin(a, b, k) = mix(b, a, h) - k h (1 - h),  h = clamp(0.5 + 0.5 (b - a) / k, 0, 1)
 * smin(a, b, k) >= min(a, b) - k/4 이므로, 감싸는 구 거리(lb)가 아래 조건이면 건너뛰어도 값이 같습니다.
 *   부모 없음: lb > d + k        부모 있음: lb > d + k 이고 부모의 lb > d + k/4
 */
export function sceneDistance(pps: PreparedPart[], p: Vec3): number {
  let d = 1e9;
  for (let i = 0; i < pps.length; i++) {
    const pp = pps[i];
    const lb = v3.len(v3.sub(p, pp.bound.center)) - pp.bound.radius;
    const par = pp.parent;
    if (par < 0) {
      if (lb > d + pp.k) continue;
      d = smin(d, partDistance(pp, p), pp.k);
    } else {
      const pb = pps[par].bound;
      if (lb > d + pp.k && v3.len(v3.sub(p, pb.center)) - pb.radius > d + 0.25 * pp.k) continue;
      d = Math.min(d, smin(partDistance(pps[par], p), partDistance(pp, p), pp.k));
    }
  }
  return d;
}
