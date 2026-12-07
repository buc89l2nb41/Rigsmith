// 뼈대(스켈레톤). 본마다 바인드 포즈(기준 자세)의 월드 위치와 방향을 둡니다.
// 본의 로컬 +Y 축이 머리(head) → 꼬리(tail) 방향입니다. 부품은 본 로컬 좌표로 붙습니다.
import { type Quat, type Vec3, mat3MulVec, quatFromYTo, quatMul, quatToMat3, v3 } from './math.ts';
import type { Part, ShapeKind } from './parts.ts';
import { type ProfileSpec, profileFrame } from './profile.ts';
import type { PartPattern } from './pattern.ts';

export interface Bone {
  name: string;
  parent: string | null;
  head: Vec3;
  tail: Vec3;
  /** 월드 회전. 로컬 +Y가 head → tail 방향입니다. */
  rotation: Quat;
  /** 부품이 붙지 않는 보조 본(루트, IK 타깃)입니다. 본 덮기 검사에서 뺍니다. */
  helper?: boolean;
  /**
   * 관절 보조 본: 다른 본(source)의 로컬 회전을 factor만큼만 따라 돕니다(예: 팔꿈치 굽힘의 절반).
   * 이음매 정점을 이 본에 나눠 실으면 LBS의 관절 쪼그라듦이 줄어듭니다.
   */
  drive?: { source: string; factor: number };
}

export interface Skeleton {
  bones: Bone[];
}

export function makeBone(name: string, parent: string | null, head: Vec3, tail: Vec3, helper = false): Bone {
  return { name, parent, head, tail, rotation: quatFromYTo(v3.sub(tail, head)), helper };
}

export function boneLength(b: Bone): number {
  return v3.len(v3.sub(b.tail, b.head));
}

export function boneIndex(sk: Skeleton): Map<string, number> {
  return new Map(sk.bones.map((b, i) => [b.name, i]));
}

/** 본 로컬 좌표로 적은 부품 정의입니다. 설계 JSON에 들어가는 형태입니다. */
export interface PartSpec {
  id: string;
  bone: string;
  shape: ShapeKind;
  /** 본 머리 기준 로컬 위치(m). */
  offset: Vec3;
  /** 본 로컬 회전. 생략하면 본 방향 그대로입니다. */
  rotation?: Quat;
  size: number[];
  color: Vec3;
  k: number;
  /** 웨이트가 섞이는 띠의 폭(m). 생략하면 k와 같습니다. */
  weightBand?: number;
  /** 둘째 색 무늬 */
  pattern?: PartPattern;
  /** 로우폴리 부품별 고리 각 수·줄 수(parts.ts Part) */
  facets?: number;
  rows?: number;
  /** 윤곽 껍질 원래 값 */
  profile?: ProfileSpec;
}

/** 본 로컬 부품을 바인드 포즈의 월드 부품으로 바꿉니다. */
export function placeParts(sk: Skeleton, specs: PartSpec[]): Part[] {
  const idx = boneIndex(sk);
  const parentOf = new Map(sk.bones.map((b) => [b.name, b.parent]));
  const firstPartOfBone = new Map<string, number>();
  return specs.map((s, i) => {
    const bi = idx.get(s.bone);
    if (bi === undefined) throw new Error(`부품 ${s.id}의 본 ${s.bone}이 뼈대에 없습니다.`);
    const b = sk.bones[bi];
    const m = quatToMat3(b.rotation);
    // 녹여 붙일 부모 부품: 같은 본의 첫 부품, 없으면 부품이 있는 가장 가까운 조상 본의 첫 부품
    let blendParent: number | undefined = firstPartOfBone.get(s.bone);
    for (let bn = parentOf.get(s.bone) ?? null; blendParent === undefined && bn !== null; bn = parentOf.get(bn) ?? null) {
      blendParent = firstPartOfBone.get(bn);
    }
    if (!firstPartOfBone.has(s.bone)) firstPartOfBone.set(s.bone, i);
    return {
      id: s.id,
      bone: s.bone,
      shape: s.shape,
      position: v3.add(b.head, mat3MulVec(m, s.offset)),
      // 윤곽 껍질은 +Z(위 높이 쪽)가 월드 위를 보도록 본 축을 돌려 놓습니다.
      rotation: ((base) => (s.rotation ? quatMul(base, s.rotation) : base))(s.shape === 'profile' ? profileFrame(v3.sub(b.tail, b.head)) : b.rotation),
      size: s.size,
      color: s.color,
      k: s.k,
      weightBand: s.weightBand,
      pattern: s.pattern,
      ...(s.facets ? { facets: s.facets, rows: s.rows } : {}),
      ...(s.profile ? { profile: s.profile } : {}),
      blendParent,
    };
  });
}
