// 스키닝: 정점을 본 웨이트대로 움직이기.
//  - LBS(선형 블렌드): 본마다 옮긴 위치를 웨이트로 평균. GLB 표준이 이 방식입니다. 굽힌 관절이 쪼그라들기 쉽습니다.
//  - DQS(듀얼 쿼터니언): 회전을 섞은 뒤 한 번에 옮깁니다. 쪼그라듦이 덜하지만 GLB 표준에는 없어 툴 화면 전용입니다.
// 관절 부피 변화율도 여기서 잽니다.
import type { Mesh } from './mesh.ts';
import { type Quat, type Vec3, quatAxisAngle, quatMul, quatRotate, v3 } from './math.ts';
import { type Pose, type RigidXf, emptyPose, localRotForDirection, solvePose } from './pose.ts';
import type { Skeleton } from './skeleton.ts';
import { MAX_INFLUENCES, type HelperTriple, type WeightPrep, applyJointHelpers, weightsAt } from './weights.ts';

export interface SkinData {
  joints: Uint16Array;  // 정점당 4
  weights: Float32Array; // 정점당 4, 합 1
}

/** triples를 주면 이음매 웨이트를 관절 보조 본에 나눠 싣습니다. */
export function computeSkinData(mesh: Mesh, w: WeightPrep, triples: HelperTriple[] = []): SkinData {
  const n = mesh.positions.length / 3;
  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  const scratch = new Float64Array(w.pps.length);
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    const raw = weightsAt(w, p, scratch);
    const vw = triples.length ? applyJointHelpers(raw, triples) : raw;
    for (let k = 0; k < MAX_INFLUENCES; k++) {
      joints[i * 4 + k] = vw.bones[k] ?? 0;
      weights[i * 4 + k] = vw.weights[k] ?? 0;
    }
  }
  return { joints, weights };
}

export function skinLBS(pos: Float32Array, sd: SkinData, skin: RigidXf[], out = new Float32Array(pos.length)): Float32Array {
  for (let i = 0; i < pos.length / 3; i++) {
    const p: Vec3 = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      const w = sd.weights[i * 4 + k];
      if (w === 0) continue;
      const s = skin[sd.joints[i * 4 + k]];
      const r = quatRotate(s.q, p);
      x += w * (r[0] + s.t[0]); y += w * (r[1] + s.t[1]); z += w * (r[2] + s.t[2]);
    }
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  return out;
}

/** 이동 t와 회전 q로 듀얼 쿼터니언의 듀얼 부분: 0.5 · (t, 0) ⊗ q */
export function dualPart(q: Quat, t: Vec3): Quat {
  const d = quatMul([t[0], t[1], t[2], 0], q);
  return [0.5 * d[0], 0.5 * d[1], 0.5 * d[2], 0.5 * d[3]];
}

export function skinDQS(pos: Float32Array, sd: SkinData, skin: RigidXf[], out = new Float32Array(pos.length)): Float32Array {
  const duals = skin.map((s) => dualPart(s.q, s.t));
  for (let i = 0; i < pos.length / 3; i++) {
    const p: Vec3 = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const r: Quat = [0, 0, 0, 0];
    const d: Quat = [0, 0, 0, 0];
    let q0: Quat | null = null;
    for (let k = 0; k < 4; k++) {
      const w = sd.weights[i * 4 + k];
      if (w === 0) continue;
      const j = sd.joints[i * 4 + k];
      const q = skin[j].q;
      if (!q0) q0 = q;
      // 같은 반구로 맞춥니다(q와 -q는 같은 회전).
      const sgn = q0[0] * q[0] + q0[1] * q[1] + q0[2] * q[2] + q0[3] * q[3] < 0 ? -w : w;
      for (let c = 0; c < 4; c++) { r[c] += sgn * q[c]; d[c] += sgn * duals[j][c]; }
    }
    const len = Math.hypot(r[0], r[1], r[2], r[3]) || 1;
    for (let c = 0; c < 4; c++) { r[c] /= len; d[c] /= len; }
    const rp = quatRotate(r, p);
    // 이동 = 2 · (d ⊗ r*)의 벡터 부분 = 2(r.w·d.xyz − d.w·r.xyz + r.xyz × d.xyz)
    const cx = r[1] * d[2] - r[2] * d[1], cy = r[2] * d[0] - r[0] * d[2], cz = r[0] * d[1] - r[1] * d[0];
    out[i * 3] = rp[0] + 2 * (r[3] * d[0] - d[3] * r[0] + cx);
    out[i * 3 + 1] = rp[1] + 2 * (r[3] * d[1] - d[3] * r[1] + cy);
    out[i * 3 + 2] = rp[2] + 2 * (r[3] * d[2] - d[3] * r[2] + cz);
  }
  return out;
}

// ---- 관절 시험 자세와 부피 변화율 ----

export type JointTest = 'elbow' | 'knee' | 'armDown';
export const JOINT_TESTS: Record<JointTest, { label: string; bone: string; maxDeg: number }> = {
  elbow: { label: '팔꿈치 굽히기', bone: 'LeftLowerArm', maxDeg: 120 },
  knee: { label: '무릎 굽히기', bone: 'LeftLowerLeg', maxDeg: 120 },
  armDown: { label: 'T포즈에서 팔 내리기', bone: 'LeftUpperArm', maxDeg: 70 },
};

/** 왼쪽 관절 하나만 굽힌 자세. amount 0~1 */
export function jointTestPose(sk: Skeleton, test: JointTest, amount: number): Pose {
  const pose = emptyPose();
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const cfg = JOINT_TESTS[test];
  const bi = idx.get(cfg.bone)!;
  const b = sk.bones[bi];
  const a = (cfg.maxDeg * Math.PI * amount) / 180;
  const bindDir = v3.norm(v3.sub(b.tail, b.head));
  let axis: Vec3;
  if (test === 'elbow') axis = [0, -1, 0];      // 팔뚝을 앞(+Z)으로
  else if (test === 'knee') axis = [1, 0, 0];   // 정강이를 뒤(-Z)로. (처음에 [-1,0,0]으로 넣어 앞으로 접혔던 것을 고침)
  else axis = [0, 0, -1];                        // 왼팔(+X)을 아래로
  const dir = quatRotate(quatAxisAngle(axis, a), bindDir);
  pose.local.set(bi, localRotForDirection(b.rotation, [0, 0, 0, 1], dir));
  return pose;
}

/**
 * 관절 부피 변화율.
 * 영역 = 움직인 본(시험 본과 그 아래 본)의 웨이트가 0과 1 사이인 정점을 하나라도 가진 삼각형(이음매 띠).
 * 띠 삼각형이 관절 중심과 이루는 원뿔 부피의 합을 바인드와 자세에서 비교합니다.
 * 띠 바깥 정점은 단단히 움직이거나(웨이트 1) 가만히 있어서(0), 잘린 두 끝 뚜껑의 원뿔 부피는 변하지 않습니다.
 * 그래서 이 차이는 관절 부근 닫힌 부피의 차이와 같습니다. 비율의 분모는 바인드의 띠 원뿔 부피입니다.
 */
export function jointVolumeChange(mesh: Mesh, sd: SkinData, sk: Skeleton, test: JointTest, posedPositions: Float32Array, skin: RigidXf[]): { ratio: number; bandTris: number } {
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const root = idx.get(JOINT_TESTS[test].bone)!;
  // 본을 셋으로 나눕니다: 가만히 있는 본, 시험 본과 똑같이 움직인 본, 그 밖(보조 본처럼 일부만 돈 본).
  const same = (a: RigidXf, b: RigidXf) => Math.abs(Math.abs(a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3]) - 1) < 1e-9 && v3.len(v3.sub(a.t, b.t)) < 1e-9;
  const ident: RigidXf = { q: [0, 0, 0, 1], t: [0, 0, 0] };
  const kind = skin.map((x) => (same(x, ident) ? 0 : same(x, skin[root]) ? 1 : 2));
  const n = mesh.positions.length / 3;
  const inBand = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let s0 = 0, s1 = 0, other = 0;
    for (let k = 0; k < 4; k++) {
      const w = sd.weights[i * 4 + k];
      if (w <= 1e-6) continue;
      const kk = kind[sd.joints[i * 4 + k]];
      if (kk === 0) s0 += w; else if (kk === 1) s1 += w; else other += w;
    }
    // 띠 = 통째로 가만히 있지도, 통째로 시험 본과 같이 움직이지도 않는 정점
    inBand[i] = other > 1e-6 || (s0 > 1e-3 && s1 > 1e-3) ? 1 : 0;
  }
  const c = sk.bones[root].head; // 관절 중심(부모는 가만히 있으므로 자세에서도 같음)
  const cone = (P: ArrayLike<number>, a: number, b: number, d: number) => {
    const ax = P[a * 3] - c[0], ay = P[a * 3 + 1] - c[1], az = P[a * 3 + 2] - c[2];
    const bx = P[b * 3] - c[0], by = P[b * 3 + 1] - c[1], bz = P[b * 3 + 2] - c[2];
    const dx = P[d * 3] - c[0], dy = P[d * 3 + 1] - c[1], dz = P[d * 3 + 2] - c[2];
    return (ax * (by * dz - bz * dy) - ay * (bx * dz - bz * dx) + az * (bx * dy - by * dx)) / 6;
  };
  let v0 = 0, v1 = 0, tris = 0;
  const I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    if (!inBand[I[t]] && !inBand[I[t + 1]] && !inBand[I[t + 2]]) continue;
    tris++;
    v0 += cone(mesh.positions, I[t], I[t + 1], I[t + 2]);
    v1 += cone(posedPositions, I[t], I[t + 1], I[t + 2]);
  }
  return { ratio: v0 !== 0 ? (v1 - v0) / Math.abs(v0) : 0, bandTris: tris };
}

export function measureJoint(mesh: Mesh, sd: SkinData, sk: Skeleton, test: JointTest, amount = 1) {
  const ps = solvePose(sk, jointTestPose(sk, test, amount));
  const lbs = skinLBS(mesh.positions, sd, ps.skin);
  const dqs = skinDQS(mesh.positions, sd, ps.skin);
  return { lbs: jointVolumeChange(mesh, sd, sk, test, lbs, ps.skin), dqs: jointVolumeChange(mesh, sd, sk, test, dqs, ps.skin), skin: ps.skin };
}
