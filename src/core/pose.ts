// 자세(포즈)와 정방향 계산(FK).
// 자세는 본마다 "바인드 자세에서 본 로컬 축 기준으로 얼마나 더 돌렸나"(로컬 회전)로 적습니다.
// 루트 본만 위치 이동(rootOffset)을 가질 수 있습니다.
// 결과는 본마다 스키닝 변환 S = 자세 월드 × 바인드 월드⁻¹ (회전 q + 이동 t)입니다.
//   자세의 점 = S(바인드의 점) = q ⊗ p + t
import { type Quat, type Vec3, quatConj, quatMul, quatNorm, quatRotate, quatSlerp, v3 } from './math.ts';
import type { Part } from './parts.ts';
import type { Skeleton } from './skeleton.ts';

export interface RigidXf { q: Quat; t: Vec3 }

export interface Pose {
  /** 본 번호 → 로컬 회전(없으면 바인드 그대로) */
  local: Map<number, Quat>;
  rootOffset: Vec3;
}

export const emptyPose = (): Pose => ({ local: new Map(), rootOffset: [0, 0, 0] });

export interface PosedSkeleton {
  /** 본마다 스키닝 변환 */
  skin: RigidXf[];
  /** 본마다 자세의 월드 회전(로컬 +Y가 본 방향) */
  worldRot: Quat[];
  head: Vec3[];
  tail: Vec3[];
}

export function parentIndices(sk: Skeleton): Int32Array {
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  return Int32Array.from(sk.bones.map((b) => (b.parent === null ? -1 : idx.get(b.parent)!)));
}

/** 본은 부모가 앞에 오도록 정렬돼 있어야 합니다(틀과 심기가 그렇게 만듭니다). */
export function solvePose(sk: Skeleton, pose: Pose, parents = parentIndices(sk)): PosedSkeleton {
  const n = sk.bones.length;
  const skin: RigidXf[] = new Array(n);
  const worldRot: Quat[] = new Array(n);
  const head: Vec3[] = new Array(n);
  const tail: Vec3[] = new Array(n);
  const byName = new Map(sk.bones.map((b, i) => [b.name, i]));
  for (let i = 0; i < n; i++) {
    const b = sk.bones[i];
    const p = parents[i];
    if (p >= i) throw new Error(`본 ${b.name}의 부모가 뒤에 있습니다.`);
    // 관절 보조 본은 원본 본 로컬 회전의 일부만 따라 돕니다.
    const src = b.drive ? byName.get(b.drive.source) : undefined;
    const lq: Quat = src !== undefined
      ? quatSlerp([0, 0, 0, 1], pose.local.get(src) ?? [0, 0, 0, 1], b.drive!.factor)
      : pose.local.get(i) ?? [0, 0, 0, 1];
    // 자세 월드 회전 = (부모 스키닝 회전 ∘ 바인드 회전) ∘ 로컬 회전
    const parentSkinQ: Quat = p < 0 ? [0, 0, 0, 1] : skin[p].q;
    const wr = quatNorm(quatMul(quatMul(parentSkinQ, b.rotation), lq));
    worldRot[i] = wr;
    // 머리 위치: 부모 스키닝 변환을 바인드 머리에 적용(루트는 rootOffset)
    const h: Vec3 = p < 0 ? v3.add(b.head, pose.rootOffset) : v3.add(quatRotate(skin[p].q, b.head), skin[p].t);
    head[i] = h;
    // 스키닝 회전 = 자세 월드 회전 ∘ 바인드 회전⁻¹
    const sq = quatNorm(quatMul(wr, quatConj(b.rotation)));
    const st = v3.sub(h, quatRotate(sq, b.head));
    skin[i] = { q: sq, t: st };
    tail[i] = v3.add(quatRotate(sq, b.tail), st);
  }
  return { skin, worldRot, head, tail };
}

export const applyXf = (x: RigidXf, p: Vec3): Vec3 => v3.add(quatRotate(x.q, p), x.t);

/**
 * 본의 자세 월드 방향을 원하는 방향(dir)으로 맞추는 로컬 회전을 구합니다(비틀림 없이 가장 짧게).
 * 부모까지 자세가 이미 정해진 상태(parentSkinQ)를 받습니다.
 */
export function localRotForDirection(boneRot: Quat, parentSkinQ: Quat, dir: Vec3): Quat {
  // 로컬 회전이 없을 때의 월드 회전
  const base = quatMul(parentSkinQ, boneRot);
  // 그때 본 방향(로컬 +Y)
  const cur = quatRotate(base, [0, 1, 0]);
  // 월드에서 cur → dir 회전 w, 그러면 base' = w ∘ base = base ∘ lq → lq = base⁻¹ ∘ w ∘ base
  const w = fromTo(cur, dir);
  return quatNorm(quatMul(quatMul(quatConj(base), w), base));
}

function fromTo(a: Vec3, b: Vec3): Quat {
  const u = v3.norm(a);
  const w = v3.norm(b);
  const c = v3.dot(u, w);
  if (c < -0.999999) {
    const ax = Math.abs(u[0]) < 0.9 ? v3.cross(u, [1, 0, 0]) : v3.cross(u, [0, 1, 0]);
    const n = v3.norm(ax);
    return [n[0], n[1], n[2], 0];
  }
  const ax = v3.cross(u, w);
  return quatNorm([ax[0], ax[1], ax[2], 1 + c]);
}

export const invertXf = (x: RigidXf): RigidXf => {
  const qi = quatConj(x.q);
  return { q: qi, t: v3.scale(quatRotate(qi, x.t), -1) };
};

/** 바인드 부품을 자세로 옮깁니다. 부품은 자기 본과 함께 단단히 움직입니다(화면 미리보기용). */
export function poseParts(parts: Part[], boneIndex: Map<string, number>, ps: PosedSkeleton): Part[] {
  return parts.map((p) => {
    const x = ps.skin[boneIndex.get(p.bone)!];
    return { ...p, position: applyXf(x, p.position), rotation: quatNorm(quatMul(x.q, p.rotation)) };
  });
}

/** 자세의 본 위치로 뼈대를 새로 만듭니다(겹쳐 그리기용). */
export function posedSkeleton(sk: Skeleton, ps: PosedSkeleton): Skeleton {
  return { bones: sk.bones.map((b, i) => ({ ...b, head: ps.head[i], tail: ps.tail[i], rotation: ps.worldRot[i] })) };
}
