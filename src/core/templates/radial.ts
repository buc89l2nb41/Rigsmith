// 방사형 틀: 문어(몸 위로 높은 외투막), 불가사리(외투막 0, 납작). 팔은 몸 둘레에 고르게 뻗습니다.
// 본: Body(루트, 몸 가운데) → Mantle(위로, 외투막이 있을 때), Arm{i}_{k}(i = 1..팔 수, k = 1..마디 수)
// 움직임: 팔마다 XPBD 사슬. 쉬는 모양을 시간에 따라 말아 올리고 풀며, 중력과 땅에 닿음이 더해집니다.
import { type Animator, type ChainState, type Colors, type Params, PlantLayer, SimClock, type TemplateDef, aimChain, initChain, parentIndices, skinQOf, stepChain } from '../creature.ts';
import { type Vec3, quatAxisAngle, quatRotate, v3 } from '../math.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const armName = (i: number, k: number) => `Arm${i + 1}_${k + 1}`;

function layout(p: Params) {
  const arms = Math.round(p.arms);
  const segs = Math.round(p.armSegments);
  const R = p.bodyRadius;
  const ar = p.armRadius;
  const flat = p.mantleHeight <= 0.01;
  // 몸 가운데 높이: 납작한 몸은 팔 높이 근처, 문어는 몸 반지름만큼 떠 있음
  const y0 = flat ? Math.max(ar, R * 0.3) : R * 0.95 + ar * 0.5;
  // 납작한 몸(불가사리)은 팔이 몸 가운데에서 시작합니다(팔끼리 가운데에서 합쳐짐). 그만큼 팔 본이 깁니다.
  return { arms, segs, R, ar, flat, y0, tip: Math.max(0.003, ar * (1 - p.taper)), seg: (p.armLength + (flat ? R : 0)) / segs };
}

/** i번째 팔의 바인드 점들: 몸 테두리에서 시작해 땅으로 내려가 바깥으로 뻗습니다. */
function armRestPoints(p: Params, L: ReturnType<typeof layout>, i: number): Vec3[] {
  const phi = (TAU * i) / L.arms + (L.arms % 2 ? Math.PI / 2 : 0);
  const out: Vec3 = [Math.sin(phi), 0, Math.cos(phi)];
  const start: Vec3 = L.flat ? [0, L.y0, 0] : v3.add([0, L.y0 - L.R * 0.45, 0], v3.scale(out, L.R * 0.9));
  const pts: Vec3[] = [start];
  const groundY = L.ar * 0.9;
  for (let k = 0; k < L.segs; k++) {
    const prev = pts[k];
    // 처짐: 앞쪽 마디는 droop만큼 아래로 기울고, 땅에 닿으면 수평
    const fall = prev[1] - groundY;
    const pitch = fall > 1e-4 ? Math.min(1.2, p.droop * 1.4 * Math.min(1, fall / (L.seg * 1.2)) + 0.05) : 0;
    let dir: Vec3 = v3.norm([out[0] * Math.cos(pitch), -Math.sin(pitch), out[2] * Math.cos(pitch)]);
    let next = v3.add(prev, v3.scale(dir, L.seg));
    if (next[1] < groundY) { // 땅 아래로 가면 땅 위로 맞추고 길이 유지
      const dy = groundY - prev[1];
      const h = Math.sqrt(Math.max(0, L.seg * L.seg - dy * dy));
      dir = v3.norm([out[0] * h, dy, out[2] * h]);
      next = v3.add(prev, v3.scale(dir, L.seg));
    }
    pts.push(next);
  }
  return pts;
}

export const radialTemplate: TemplateDef = {
  id: 'radial',
  label: '방사형',
  examples: '문어, 불가사리',
  bindPose: 'rest',
  params: [
    { key: 'arms', label: '팔 수', unit: 'count', min: 3, max: 10, step: 1, default: 8 },
    { key: 'armSegments', label: '팔 마디 수', unit: 'count', min: 3, max: 12, step: 1, default: 8 },
    { key: 'armLength', label: '팔 길이', unit: 'm', min: 0.12, max: 1.6, step: 0.01, default: 0.55 },
    { key: 'armRadius', label: '팔 굵기 (뿌리 반지름)', unit: 'm', min: 0.01, max: 0.12, step: 0.001, default: 0.032 },
    { key: 'taper', label: '팔 끝으로 가늘어짐', unit: 'ratio', min: 0, max: 0.9, step: 0.01, default: 0.75 },
    { key: 'bodyRadius', label: '몸 반지름', unit: 'm', min: 0.04, max: 0.5, step: 0.005, default: 0.13 },
    { key: 'mantleHeight', label: '외투막 높이 (몸 반지름 배율, 0=납작)', unit: 'ratio', min: 0, max: 3, step: 0.05, default: 1.5, note: '문어 머리처럼 위로 솟은 부분. 0이면 불가사리처럼 납작' },
    { key: 'droop', label: '팔 처짐', unit: 'ratio', min: 0, max: 1, step: 0.01, default: 0.7 },
  ],
  palette: [
    { key: 'body', label: '몸', default: '#c4615a' },
    { key: 'accent', label: '빨판·무늬', default: '#f0c3a6' },
  ],
  clips: () => [{ name: 'Crawl', mode: 'crawl', period: 2 }, { name: 'Idle', mode: 'idle', period: 4 }],
  modes: () => [{ mode: 'still', label: '정지' }, { mode: 'crawl', label: '꿈틀대기' }, { mode: 'idle', label: '쉬기' }],
  validate(p) {
    const L = layout(p);
    const bones = 2 + L.arms * L.segs;
    return bones > 120 ? [`본이 ${bones}개입니다. 팔 수 × 팔 마디 수를 118 이하로 줄이세요.`] : [];
  },
  build(p: Params, colors: Colors) {
    const L = layout(p);
    const bones: Bone[] = [makeBone('Body', null, [0, L.y0, 0], [0, L.y0 + L.R * (L.flat ? 0.2 : 0.5), 0])];
    const specs: PartSpec[] = [];
    specs.push({ id: 'Body_0', bone: 'Body', shape: 'ellipsoid', offset: [0, 0, 0], size: [L.R, L.flat ? L.R * 0.32 : L.R * 0.75, L.R], color: colors.body, k: L.R * 0.25 });
    if (!L.flat) {
      const mh = L.R * p.mantleHeight;
      bones.push(makeBone('Mantle', 'Body', [0, L.y0 + L.R * 0.5, 0], [0, L.y0 + L.R * 0.5 + mh, -mh * 0.25]));
      specs.push({ id: 'Mantle_0', bone: 'Mantle', shape: 'ellipsoid', offset: [0, mh * 0.42, 0], size: [L.R * 0.92, mh * 0.6 + L.R * 0.25, L.R * 0.95], color: colors.body, k: L.R * 0.3, weightBand: L.R * 0.2 });
      // 눈
      for (const sx of [1, -1]) specs.push({ id: `Body_eye${sx > 0 ? 'L' : 'R'}`, bone: 'Body', shape: 'ellipsoid', offset: [sx * L.R * 0.42, L.R * 0.45, L.R * 0.72], size: [L.R * 0.16, L.R * 0.2, L.R * 0.12], color: colors.accent, k: 0.002, weightBand: 0.001 });
    }
    for (let i = 0; i < L.arms; i++) {
      const pts = armRestPoints(p, L, i);
      for (let k = 0; k < L.segs; k++) {
        const name = armName(i, k);
        bones.push(makeBone(name, k ? armName(i, k - 1) : 'Body', pts[k], pts[k + 1]));
        const a = L.ar + (L.tip - L.ar) * (k / L.segs);
        const b = Math.max(L.ar + (L.tip - L.ar) * ((k + 1) / L.segs), a - 0.9 * L.seg);
        specs.push({ id: `${name}_0`, bone: name, shape: 'roundCone', offset: [0, 0, 0], size: [L.seg, a, b], color: k >= L.segs - 2 ? colors.accent : colors.body, k: k === 0 ? Math.min(L.ar * 1.4, L.R * 0.5) : 0.45 * a, weightBand: k === 0 ? 0.1 * a : 0.3 * a });
      }
    }
    return { skeleton: { bones }, specs };
  },
  animator: (sk, p, plants) => new RadialAnimator(sk, p, plants),
};

class RadialAnimator implements Animator {
  readonly parents: Int32Array;
  private L: ReturnType<typeof layout>;
  private armBones: number[][];
  private body: number;
  private mantle: number;
  private clock = new SimClock();
  private states: ChainState[] | null = null;
  private plants: PlantLayer;
  colliders: { c: Vec3; r: number }[] = [];
  constructor(private sk: Skeleton, p: Params, plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    this.L = layout(p);
    const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
    this.armBones = Array.from({ length: this.L.arms }, (_, i) => Array.from({ length: this.L.segs }, (_, k) => idx.get(armName(i, k))!));
    this.body = idx.get('Body')!;
    this.mantle = idx.get('Mantle') ?? -1;
    this.plants = new PlantLayer(sk, plants, p.armLength);
  }

  poseAt(t: number, mode: string): Pose {
    const pose = emptyPose();
    if (mode !== 'still' || this.colliders.length) this.arms(pose, t, mode);
    this.plants.apply(pose, t);
    return pose;
  }

  /** 몸 출렁임 + 팔 XPBD. 쉬는 방향을 팔마다 다른 박자로 들어 올렸다 내립니다. */
  private arms(pose: Pose, t: number, mode: string) {
    const crawl = mode === 'crawl';
    const T = crawl ? 2 : 4;
    const L = this.L;
    const bodyAt = (time: number) => {
      const bob = (crawl ? 0.18 : 0.06) * L.R * Math.sin((TAU * time) / T);
      return { bob, sway: (crawl ? 0.12 : 0.04) * Math.sin((TAU * time) / T + 0.7) };
    };
    const b0 = bodyAt(t);
    pose.rootOffset = [0, b0.bob, 0];
    pose.local.set(this.body, quatAxisAngle([0, 1, 0], b0.sway * 0.5));
    if (this.mantle >= 0) pose.local.set(this.mantle, quatAxisAngle([1, 0, 0], (crawl ? 0.12 : 0.05) * Math.sin((TAU * t) / T - 0.9)));
    const bodyQ = skinQOf(this.sk, pose, this.parents, this.body);
    const rests = this.armBones.map((bs) => [this.sk.bones[bs[0]].head, ...bs.map((b) => this.sk.bones[b].tail)]);
    const lens = Array(L.segs).fill(L.seg);
    const radii = Array.from({ length: L.segs + 1 }, (_, k) => L.ar + (L.tip - L.ar) * (k / L.segs));
    const restDirs = (i: number, time: number): Vec3[] => {
      const r = rests[i];
      const ph = (TAU * i) / L.arms * (crawl ? 1.5 : 1);
      const lift = (crawl ? 0.9 : 0.35) * (0.5 + 0.5 * Math.sin((TAU * time) / T - ph));
      const b = bodyAt(time);
      const q = quatAxisAngle([0, 1, 0], b.sway * 0.5);
      return Array.from({ length: L.segs }, (_, k) => {
        const s = (k + 0.5) / L.segs;
        const d = v3.norm(v3.sub(r[k + 1], r[k]));
        // 바깥 방향을 축으로 말아 올림(끝으로 갈수록 크게)
        const out = v3.norm([d[0], 0, d[2]]);
        const axis = v3.norm(v3.cross([0, 1, 0], out));
        const curl = lift * s * 1.6 + (crawl ? 0.25 * Math.sin((TAU * time) / T * 2 - 3 * s - ph) : 0);
        return quatRotate(q, quatRotate(quatAxisAngle(axis, -curl), d));
      });
    };
    this.clock.advance(t, () => { this.states = null; }, (time) => {
      if (!this.states) this.states = rests.map((r) => initChain(r));
      const b = bodyAt(time);
      const q = quatAxisAngle([0, 1, 0], b.sway * 0.5);
      this.states.forEach((st, i) => {
        const root = v3.add(quatRotate(q, v3.sub(rests[i][0], [0, L.y0, 0])), [0, L.y0 + b.bob, 0]);
        stepChain(st, root, restDirs(i, time), { lens, radii, bendCompliance: 5e-4, damping: 0.05, gravity: 0.6, ground: 0, spheres: this.colliders });
      });
    });
    if (!this.states) this.states = rests.map((r) => initChain(r));
    this.states.forEach((st, i) => aimChain(this.sk, pose, this.armBones[i], st.pos, bodyQ));
  }
}
