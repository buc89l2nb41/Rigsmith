// 절차적 움직임: 숨쉬기, 제자리 IK 걷기, 팔 내리기, 머리·팔 2차 흔들림, 심은 사슬의 흔들림·회전.
// 같은 시간(t)과 같은 시작 상태면 같은 자세가 나옵니다. 사슬 물리는 1/60초 고정 간격으로만 진행합니다.
import { type Quat, type Vec3, quatAxisAngle, quatConj, quatMul, quatNorm, quatRotate, v3 } from './math.ts';
import type { PlantSpec } from './planted.ts';
import { plantBoneNames } from './planted.ts';
import { type Pose, type PosedSkeleton, applyXf, emptyPose, localRotForDirection, parentIndices, solvePose } from './pose.ts';
import type { Skeleton } from './skeleton.ts';

export type MotionMode = 'still' | 'breathe' | 'walk';

export interface MotionOptions {
  mode: MotionMode;
  /** 팔 내리기 0~1 (1이면 T포즈에서 70도 내림). 걷기는 항상 1입니다. */
  armsDown: number;
  height: number;
}

export const SIM_DT = 1 / 60;

interface ChainState { pos: Vec3[]; prev: Vec3[] }

/** 한 생물의 움직임 상태. 사슬 물리 상태를 들고 있습니다. */
export class MotionRig {
  readonly parents: Int32Array;
  readonly idx: Map<string, number>;
  private chains = new Map<string, ChainState>();
  private simTime = 0;

  constructor(readonly sk: Skeleton, readonly plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    this.idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  }

  private i(name: string): number {
    const v = this.idx.get(name);
    if (v === undefined) throw new Error(`본 ${name}이 없습니다.`);
    return v;
  }

  /** 지금까지 쌓은 로컬 회전으로 FK를 풀고, 본 하나를 월드 방향 dir로 맞춥니다. */
  private aim(pose: Pose, bone: number, dir: Vec3): PosedSkeleton {
    const ps = solvePose(this.sk, pose, this.parents);
    const p = this.parents[bone];
    const parentQ: Quat = p < 0 ? [0, 0, 0, 1] : ps.skin[p].q;
    pose.local.set(bone, localRotForDirection(this.sk.bones[bone].rotation, parentQ, dir));
    return ps;
  }

  private rotLocal(pose: Pose, name: string, axis: Vec3, angle: number) {
    const b = this.i(name);
    const prev = pose.local.get(b) ?? [0, 0, 0, 1];
    // axis는 월드 축(바인드 기준). 본 로컬 축으로 바꿔 곱합니다.
    const lax = quatRotate(quatConj(this.sk.bones[b].rotation), axis);
    pose.local.set(b, quatNorm(quatMul(prev, quatAxisAngle(lax, angle))));
  }

  /** 시간 t(초)의 자세. 사슬 물리는 t까지 고정 간격으로 따라잡습니다(되감기면 처음부터 다시). */
  poseAt(t: number, opt: MotionOptions): Pose {
    const H = opt.height;
    const pose = emptyPose();
    const TAU = Math.PI * 2;
    const walking = opt.mode === 'walk';
    const armsDown = walking ? 1 : opt.armsDown;

    // 숨쉬기: 가슴·척추를 앞뒤로 조금, 어깨를 위아래로 조금 (4초 주기)
    const br = opt.mode === 'still' ? 0 : Math.sin((TAU * t) / 4);
    if (opt.mode !== 'still') {
      this.rotLocal(pose, 'Spine', [1, 0, 0], -0.015 * br);
      this.rotLocal(pose, 'Chest', [1, 0, 0], -0.025 * br);
      this.rotLocal(pose, 'LeftShoulder', [0, 0, 1], 0.02 * br);
      this.rotLocal(pose, 'RightShoulder', [0, 0, 1], -0.02 * br);
    }

    // 걷기 박자
    const T = 1.1;
    const ph = walking ? (t / T) % 1 : 0;
    if (walking) {
      // 골반: 위아래 출렁임, 좌우 흔들림, 비틀기
      pose.rootOffset = [0.008 * H * Math.sin(TAU * ph), -0.012 * H + 0.007 * H * Math.cos(2 * TAU * ph), 0];
      this.rotLocal(pose, 'Hips', [0, 1, 0], 0.08 * Math.sin(TAU * ph));
      this.rotLocal(pose, 'Chest', [0, 1, 0], -0.12 * Math.sin(TAU * ph));
    }

    // 머리 2차 흔들림: 가슴 움직임을 조금 늦게 되돌립니다.
    if (opt.mode !== 'still') this.rotLocal(pose, 'Head', [1, 0, 0], 0.012 * Math.sin((TAU * t) / 4 - 0.8) + (walking ? 0.03 * Math.sin(2 * TAU * ph - 0.6) : 0));
    if (walking) this.rotLocal(pose, 'Head', [0, 1, 0], 0.1 * Math.sin(TAU * ph));

    // 팔: T포즈에서 내리고, 걸을 때 다리와 반대로 앞뒤로 흔듭니다. 팔꿈치는 살짝 굽힙니다.
    for (const side of ['Left', 'Right'] as const) {
      const sx = side === 'Left' ? 1 : -1;
      const down = (70 * Math.PI) / 180 * armsDown;
      const swing = walking ? 0.35 * Math.sin(TAU * ph + (side === 'Left' ? 0 : Math.PI)) : 0;
      const lag = opt.mode === 'still' ? 0 : 0.03 * Math.sin((TAU * t) / 4 - 1.2);
      let dir: Vec3 = [sx * Math.cos(down), -Math.sin(down), 0];
      dir = quatRotate(quatAxisAngle([1, 0, 0], -swing - lag), dir);
      if (armsDown > 0 || walking) this.aim(pose, this.i(`${side}UpperArm`), v3.norm(dir));
      if (armsDown > 0 || walking) {
        const bend = (0.15 + (walking ? 0.15 * (0.5 + 0.5 * Math.sin(TAU * ph + (side === 'Left' ? 0 : Math.PI))) : 0)) * armsDown;
        const fore = quatRotate(quatAxisAngle([1, 0, 0], -bend), dir);
        this.aim(pose, this.i(`${side}LowerArm`), v3.norm(fore));
      }
    }

    // 다리: 제자리 걷기(러닝머신처럼 디딤발이 뒤로 밀림). 두 관절 IK로 무릎을 풉니다.
    if (walking) {
      for (const side of ['Left', 'Right'] as const) {
        const legPh = (ph + (side === 'Left' ? 0 : 0.5)) % 1;
        const ul = this.sk.bones[this.i(`${side}UpperLeg`)];
        const ll = this.sk.bones[this.i(`${side}LowerLeg`)];
        const l1 = v3.len(v3.sub(ul.tail, ul.head));
        const l2 = v3.len(v3.sub(ll.tail, ll.head));
        const stride = 0.42 * (l1 + l2);
        const stanceFrac = 0.6;
        let z: number;
        let lift: number;
        if (legPh < stanceFrac) {
          const s = legPh / stanceFrac;
          z = stride * (0.5 - s);
          lift = 0;
        } else {
          const s = (legPh - stanceFrac) / (1 - stanceFrac);
          z = stride * (-0.5 + s);
          lift = 0.045 * H * Math.sin(Math.PI * s);
        }
        const ankleBind = ll.tail;
        const target: Vec3 = [ankleBind[0], ankleBind[1] + lift, ankleBind[2] + z];
        const ps = solvePose(this.sk, pose, this.parents);
        const hip = ps.head[this.i(`${side}UpperLeg`)];
        const knee = solveTwoBoneKnee(hip, target, l1, l2, [0, 0, 1]);
        this.aim(pose, this.i(`${side}UpperLeg`), v3.sub(knee, hip));
        this.aim(pose, this.i(`${side}LowerLeg`), v3.sub(target, knee));
        // 발: 디딜 때는 평평하게, 들 때는 발끝을 조금 내립니다.
        const footBind = this.sk.bones[this.i(`${side}Foot`)];
        const fdir = v3.sub(footBind.tail, footBind.head);
        const tilt = legPh < stanceFrac ? 0 : -0.35 * Math.sin(Math.PI * ((legPh - stanceFrac) / (1 - stanceFrac)));
        this.aim(pose, this.i(`${side}Foot`), quatRotate(quatAxisAngle([1, 0, 0], -tilt), fdir));
      }
    }

    this.applyPlants(pose, t, H);
    return pose;
  }

  /** 심은 사슬: 고정 회전은 바로, 흔들림은 사슬 물리로 */
  private applyPlants(pose: Pose, t: number, H: number) {
    for (const s of this.plants) {
      const names = plantBoneNames(s);
      if (!names.every((n) => this.idx.has(n))) continue;
      const bones = names.map((n) => this.i(n));
      if (s.motion.kind === 'spin') {
        const b = bones[0];
        pose.local.set(b, quatAxisAngle([0, 1, 0], Math.PI * 2 * s.motion.speed * t));
      }
    }
    const sway = this.plants.filter((s) => s.motion.kind === 'sway' && plantBoneNames(s).every((n) => this.idx.has(n)));
    if (sway.length === 0) return;
    if (t < this.simTime - 1e-9) { this.chains.clear(); this.simTime = 0; }
    // t까지 고정 간격으로 진행합니다. 한 번에 너무 많이 밀리면(처음 열 때 등) 최근 2초만 돌립니다.
    if (t - this.simTime > 2) { this.simTime = t - 2; this.chains.clear(); }
    while (this.simTime + SIM_DT <= t + 1e-9) {
      this.simTime += SIM_DT;
      this.stepChains(sway, pose, H);
    }
    // 사슬 점을 본 방향으로 바꿉니다(뿌리부터 차례로).
    for (const s of sway) {
      const st = this.chains.get(s.name);
      if (!st) continue;
      plantBoneNames(s).forEach((n, k) => this.aim(pose, this.i(n), v3.sub(st.pos[k + 1], st.pos[k])));
    }
  }

  private stepChains(sway: PlantSpec[], pose: Pose, H: number) {
    // 몸 자세(사슬 제외)로 뿌리와 쉬는 모양을 구합니다.
    const ps = solvePose(this.sk, pose, this.parents);
    for (const s of sway) {
      if (s.motion.kind !== 'sway') continue;
      const names = plantBoneNames(s);
      const bones = names.map((n) => this.i(n));
      const parentBone = this.parents[bones[0]];
      const px = ps.skin[parentBone];
      // 쉬는 모양: 바인드 사슬을 부모와 함께 단단히 옮긴 모양
      const rest: Vec3[] = [applyXf(px, this.sk.bones[bones[0]].head), ...bones.map((b) => applyXf(px, this.sk.bones[b].tail))];
      let st = this.chains.get(s.name);
      if (!st) { st = { pos: rest.map((p) => [...p] as Vec3), prev: rest.map((p) => [...p] as Vec3) }; this.chains.set(s.name, st); }
      const { stiffness, damping, gravity } = s.motion;
      const g: Vec3 = [0, -9.8 * gravity * SIM_DT * SIM_DT, 0];
      const lens = bones.map((b) => v3.len(v3.sub(this.sk.bones[b].tail, this.sk.bones[b].head)));
      // 적분
      for (let k = 1; k < st.pos.length; k++) {
        const p = st.pos[k];
        const v = v3.scale(v3.sub(p, st.prev[k]), 1 - damping * 0.5);
        st.prev[k] = p;
        st.pos[k] = v3.add(v3.add(p, v), g);
      }
      st.pos[0] = rest[0];
      st.prev[0] = rest[0];
      // 쉬는 모양 쪽으로 당기기 + 길이 맞추기
      for (let it = 0; it < 4; it++) {
        for (let k = 1; k < st.pos.length; k++) {
          const restDir = v3.norm(v3.sub(rest[k], rest[k - 1]));
          const want = v3.add(st.pos[k - 1], v3.scale(restDir, lens[k - 1]));
          st.pos[k] = v3.add(st.pos[k], v3.scale(v3.sub(want, st.pos[k]), 0.25 * stiffness));
          const d = v3.sub(st.pos[k], st.pos[k - 1]);
          const l = v3.len(d) || 1e-9;
          st.pos[k] = v3.add(st.pos[k - 1], v3.scale(d, lens[k - 1] / l));
        }
      }
      void H;
    }
  }
}

/** 두 관절 IK: 엉덩이 a에서 목표 t까지 길이 l1, l2로 닿는 무릎 위치. pole 쪽으로 굽힙니다. */
export function solveTwoBoneKnee(a: Vec3, t: Vec3, l1: number, l2: number, pole: Vec3): Vec3 {
  const at = v3.sub(t, a);
  const dist = Math.min(Math.max(v3.len(at), Math.abs(l1 - l2) + 1e-5), l1 + l2 - 1e-5);
  const dir = v3.norm(at);
  // 코사인 법칙: 엉덩이에서 무릎까지 dir 방향 성분
  const x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const y = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  // pole에서 dir 성분을 뺀 방향으로 굽힘
  const pp = v3.sub(pole, v3.scale(dir, v3.dot(pole, dir)));
  const bendDir = v3.len(pp) > 1e-6 ? v3.norm(pp) : [0, 0, 1] as Vec3;
  return v3.add(a, v3.add(v3.scale(dir, x), v3.scale(bendDir, y)));
}
