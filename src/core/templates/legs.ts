// 다리 틀: 거미·게(옆으로 벌린 다리), 네발 짐승(몸 아래로 선 다리).
// 본: Body(루트, 몸통 앞뒤 +Z) → Head(앞), Abdomen(뒤), Leg{L|R}{i}_{k}(i = 1..쌍 수, k = 1..마디 수, 앞에서 뒤로)
// 움직임: 다리마다 디딤 점을 두고 IK로 무릎을 풉니다(제자리 걸음, 러닝머신처럼 디딘 발이 뒤로 밀림).
//   벌린 다리: 이웃 다리끼리 반 박자씩 엇갈리는 걸음(거미·곤충). 선 다리: 왼뒤 → 왼앞 → 오른뒤 → 오른앞 순서(네발 걷기).
import { type Animator, type Colors, type Params, PlantLayer, type TemplateDef, aimChain, parentIndices, skinQOf } from '../creature.ts';
import { type Vec3, quatAxisAngle, quatRotate, v3 } from '../math.ts';
import { solveTwoBoneKnee } from '../motion.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const SIDES = [['L', 1], ['R', -1]] as const;
const legName = (side: string, i: number, k: number) => `Leg${side}${i + 1}_${k + 1}`;

interface LegLayout { side: string; sx: number; i: number; hip: Vec3; foot: Vec3; lens: number[]; pole: Vec3 }

function layout(p: Params) {
  const pairs = Math.round(p.legPairs);
  const segs = Math.round(p.legSegments);
  const upright = p.legStyle >= 0.5;
  const bl = p.bodyLength;
  const br = p.bodyRadius;
  const ll = p.legLength;
  const y = Math.max(br * 1.05, ll * p.rideHeight);
  const ratios = segs === 2 ? [0.5, 0.5] : [0.36, 0.4, 0.24];
  const legs: LegLayout[] = [];
  for (const [side, sx] of SIDES) for (let i = 0; i < pairs; i++) {
    const u = pairs === 1 ? 0 : i / (pairs - 1); // 0 = 앞, 1 = 뒤
    const z = bl * (0.38 - 0.76 * u);
    const hip: Vec3 = upright ? [sx * br * 0.55, y - br * 0.25, z] : [sx * br * 0.85, y - br * 0.1, z];
    // 발: 벌린 다리는 옆으로 멀리(앞다리는 앞으로, 뒷다리는 뒤로 부채꼴), 선 다리는 몸 아래
    const fan = (0.5 - u) * 0.9;
    const reach = ll * 0.62;
    const foot: Vec3 = upright
      ? [sx * br * 0.6, 0, z + (0.5 - u) * bl * 0.1]
      : [hip[0] + sx * reach * Math.cos(fan), 0, z + reach * Math.sin(fan)];
    // 무릎 굽는 쪽: 벌린 다리는 위·바깥, 선 다리 앞다리는 뒤(-Z), 뒷다리는 앞(+Z)
    const pole: Vec3 = upright ? [0, 0, u < 0.5 ? -1 : 1] : v3.norm([sx * 0.5, 1, 0]);
    legs.push({ side, sx, i, hip, foot, lens: ratios.map((r) => r * ll), pole });
  }
  return { pairs, segs, upright, bl, br, y, legs, legR: p.legRadius };
}

/** 다리 하나의 관절 점(엉덩이 → … → 발). 3마디면 끝 마디(발목 → 발)는 발 위쪽에 거의 곧게 섭니다. */
function legPoints(L: LegLayout, foot: Vec3, upright: boolean): Vec3[] {
  const n = L.lens.length;
  let ankle = foot;
  if (n === 3) {
    const out: Vec3 = upright ? [0, 1, 0] : v3.norm([L.sx * 0.35, 1, 0]);
    ankle = v3.add(foot, v3.scale(out, L.lens[2]));
  }
  const knee = solveTwoBoneKnee(L.hip, ankle, L.lens[0], L.lens[1], L.pole);
  return n === 3 ? [L.hip, knee, ankle, foot] : [L.hip, knee, ankle];
}

export const legsTemplate: TemplateDef = {
  id: 'legs',
  label: '다리',
  examples: '거미, 게(벌린 다리), 네발 짐승(선 다리)',
  bindPose: 'rest',
  params: [
    { key: 'legPairs', label: '다리 쌍 수', unit: 'count', min: 1, max: 5, step: 1, default: 4 },
    { key: 'legSegments', label: '다리 마디 수', unit: 'count', min: 2, max: 3, step: 1, default: 3 },
    { key: 'legLength', label: '다리 길이', unit: 'm', min: 0.08, max: 1.6, step: 0.005, default: 0.42 },
    { key: 'legRadius', label: '다리 굵기 (반지름)', unit: 'm', min: 0.004, max: 0.1, step: 0.001, default: 0.012 },
    { key: 'bodyLength', label: '몸통 길이', unit: 'm', min: 0.05, max: 1.6, step: 0.005, default: 0.2 },
    { key: 'bodyRadius', label: '몸통 반지름', unit: 'm', min: 0.02, max: 0.5, step: 0.005, default: 0.075 },
    { key: 'rideHeight', label: '몸 높이 (다리 길이 배율)', unit: 'ratio', min: 0.15, max: 0.9, step: 0.01, default: 0.42 },
    { key: 'abdomen', label: '배 크기 (몸통 배율, 0=없음)', unit: 'ratio', min: 0, max: 2, step: 0.05, default: 1.35 },
    { key: 'headSize', label: '머리 크기 (몸통 배율, 0=없음)', unit: 'ratio', min: 0, max: 1.5, step: 0.05, default: 0.6 },
    { key: 'legStyle', label: '다리 모양 (0=벌림, 1=섬)', unit: 'flag', min: 0, max: 1, step: 1, default: 0 },
  ],
  palette: [
    { key: 'body', label: '몸', default: '#4a4250' },
    { key: 'accent', label: '다리·무늬', default: '#b08a5a' },
  ],
  clips: () => [{ name: 'Walk', mode: 'walk', period: 1 }, { name: 'Idle', mode: 'idle', period: 3 }],
  modes: () => [{ mode: 'still', label: '정지' }, { mode: 'walk', label: '걷기' }, { mode: 'idle', label: '쉬기' }],
  validate(p) {
    const r: string[] = [];
    const L = layout(p);
    for (const g of L.legs) {
      const n = g.lens.length;
      const ankle = n === 3 ? v3.add(g.foot, [0, g.lens[2], 0]) : g.foot;
      if (v3.len(v3.sub(ankle, g.hip)) > (g.lens[0] + g.lens[1]) * 0.995) { r.push('다리가 몸 높이에 비해 짧아 발이 땅에 닿지 않습니다. rideHeight를 줄이거나 legLength를 늘리세요.'); break; }
    }
    if (p.legRadius * 2.2 > p.bodyLength / Math.max(1, Math.round(p.legPairs)) && Math.round(p.legPairs) > 1) r.push('다리가 몸통 길이에 비해 굵어 이웃 다리가 붙습니다. legRadius를 줄이거나 bodyLength를 늘리세요.');
    return r;
  },
  build(p: Params, colors: Colors) {
    const L = layout(p);
    const bones: Bone[] = [makeBone('Body', null, [0, L.y, -L.bl / 2], [0, L.y, L.bl / 2])];
    const specs: PartSpec[] = [];
    specs.push({ id: 'Body_0', bone: 'Body', shape: 'ellipsoid', offset: [0, L.bl / 2, 0], size: [L.br, L.bl * 0.5 + L.br * 0.35, L.br * 0.8], color: colors.body, k: L.br * 0.3 });
    if (p.headSize > 0) {
      const hr = L.br * p.headSize;
      bones.push(makeBone('Head', 'Body', [0, L.y, L.bl / 2], [0, L.y + hr * 0.2, L.bl / 2 + hr * 1.4]));
      specs.push({ id: 'Head_0', bone: 'Head', shape: 'ellipsoid', offset: [0, hr * 0.7, 0], size: [hr * 0.85, hr * 0.9, hr * 0.75], color: colors.body, k: hr * 0.35 });
      for (const sx of [1, -1]) specs.push({ id: `Head_eye${sx > 0 ? 'L' : 'R'}`, bone: 'Head', shape: 'ellipsoid', offset: [sx * hr * 0.38, hr * 1.15, -hr * 0.45], size: [hr * 0.16, hr * 0.16, hr * 0.16], color: colors.accent, k: 0.002, weightBand: 0.001 });
    }
    if (p.abdomen > 0) {
      const ar = L.br * p.abdomen;
      bones.push(makeBone('Abdomen', 'Body', [0, L.y, -L.bl / 2], [0, L.y + ar * 0.35, -L.bl / 2 - ar * 1.6]));
      specs.push({ id: 'Abdomen_0', bone: 'Abdomen', shape: 'ellipsoid', offset: [0, ar * 0.85, 0], size: [ar * 0.85, ar * 0.95, ar * 0.8], color: colors.body, k: L.br * 0.35, weightBand: L.br * 0.12 });
    }
    for (const g of L.legs) {
      const pts = legPoints(g, g.foot, L.upright);
      for (let k = 0; k < g.lens.length; k++) {
        const name = legName(g.side, g.i, k);
        bones.push(makeBone(name, k ? legName(g.side, g.i, k - 1) : 'Body', pts[k], pts[k + 1]));
        const r0 = L.legR * (1 - 0.18 * k);
        const r1 = L.legR * (k === g.lens.length - 1 ? 0.55 : 1 - 0.18 * (k + 1));
        specs.push({ id: `${name}_0`, bone: name, shape: 'roundCone', offset: [0, 0, 0], size: [g.lens[k], r0, r1], color: colors.accent, k: k === 0 ? L.legR * 1.2 : L.legR * 0.45, weightBand: L.legR * 0.4 });
      }
    }
    return { skeleton: { bones }, specs };
  },
  animator: (sk, p, plants) => new LegsAnimator(sk, p, plants),
};

class LegsAnimator implements Animator {
  readonly parents: Int32Array;
  private L: ReturnType<typeof layout>;
  private legBones: number[][];
  private body: number;
  private head: number;
  private abdomen: number;
  private plants: PlantLayer;
  /** 땅 높이(화면 미리보기에서 울퉁불퉁한 땅을 줄 때). 구운 클립은 평평한 땅입니다. */
  ground: (x: number, z: number) => number = () => 0;
  constructor(private sk: Skeleton, p: Params, plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    this.L = layout(p);
    const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
    this.legBones = this.L.legs.map((g) => g.lens.map((_, k) => idx.get(legName(g.side, g.i, k))!));
    this.body = idx.get('Body')!;
    this.head = idx.get('Head') ?? -1;
    this.abdomen = idx.get('Abdomen') ?? -1;
    this.plants = new PlantLayer(sk, plants, p.legLength);
  }

  /** 다리의 걸음 위상(0~1). 0이면 디딤 시작 */
  private phaseOf(g: LegLayout): number {
    const L = this.L;
    const u = L.pairs === 1 ? 0 : g.i / (L.pairs - 1);
    if (L.upright) {
      // 네발 걷기 순서: 왼뒤 0, 왼앞 0.25, 오른뒤 0.5, 오른앞 0.75 (쌍이 많으면 사이를 나눔)
      return ((g.sx > 0 ? 0 : 0.5) + (1 - u) * 0.25) % 1;
    }
    return ((g.i % 2) * 0.5 + (g.sx > 0 ? 0 : 0.5)) % 1;
  }

  poseAt(t: number, mode: string): Pose {
    const pose = emptyPose();
    const L = this.L;
    if (mode === 'still') { this.plants.apply(pose, t); return pose; }
    const walk = mode === 'walk';
    const T = walk ? 1 : 3;
    const ph = (t / T) % 1;
    const stride = walk ? L.legs[0].lens.reduce((a, b) => a + b, 0) * (L.upright ? 0.42 : 0.3) : 0;
    const bob = walk ? 0.025 * L.y * Math.sin(TAU * ph * (L.upright ? 2 : 2)) : 0.03 * L.y * Math.sin(TAU * ph);
    pose.rootOffset = [walk ? 0.01 * L.br * Math.sin(TAU * ph) : 0, bob - (walk ? 0.02 * L.y : 0), 0];
    pose.local.set(this.body, quatAxisAngle([0, 1, 0], walk ? 0.04 * Math.sin(TAU * ph) : 0));
    if (this.head >= 0) pose.local.set(this.head, quatAxisAngle([1, 0, 0], (walk ? 0.06 : 0.04) * Math.sin(TAU * ph - 0.8)));
    if (this.abdomen >= 0) pose.local.set(this.abdomen, quatAxisAngle([1, 0, 0], (walk ? 0.08 : 0.05) * Math.sin(TAU * ph - 1.6)));
    const bodyQ = skinQOf(this.sk, pose, this.parents, this.body);
    const bodyT = v3.sub(v3.add(this.sk.bones[this.body].head, pose.rootOffset), quatRotate(bodyQ, this.sk.bones[this.body].head));
    const stance = 0.62;
    L.legs.forEach((g, li) => {
      let foot: Vec3 = g.foot;
      if (walk) {
        const lp = (ph + this.phaseOf(g)) % 1;
        let z: number, lift: number;
        if (lp < stance) { const s = lp / stance; z = stride * (0.5 - s); lift = 0; }
        else { const s = (lp - stance) / (1 - stance); z = stride * (-0.5 + s); lift = Math.min(0.35 * L.y, 0.25 * stride + 0.04 * L.y) * Math.sin(Math.PI * s); }
        foot = [g.foot[0], 0, g.foot[2] + z];
        foot[1] = this.ground(foot[0], foot[2]) + lift;
      } else {
        foot = [g.foot[0], this.ground(g.foot[0], g.foot[2]), g.foot[2]];
      }
      // 엉덩이 자리: 몸통 자세를 따라 옮긴 바인드 엉덩이
      const hip = v3.add(quatRotate(bodyQ, g.hip), bodyT);
      const pts = legPoints({ ...g, hip }, foot, L.upright);
      aimChain(this.sk, pose, this.legBones[li], pts, bodyQ);
    });
    this.plants.apply(pose, t);
    return pose;
  }
}
