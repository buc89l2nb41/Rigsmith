// 척추 파동 틀: 물고기. 머리(Head, 루트)가 앞(+Z), 척추 Spine_1..N이 뒤로, 끝에 꼬리지느러미(TailFin).
// 가슴지느러미 FinL·FinR은 머리에, 등지느러미는 Spine_2에 붙습니다. 몸은 바닥에서 떠 있습니다.
// 움직임: 몸을 따라 뒤로 흐르는 좌우 사인파(꼬리로 갈수록 크게) + 지느러미 젓기.
import { type Animator, type Colors, type Params, PlantLayer, type TemplateDef, aimChain, parentIndices, skinQOf } from '../creature.ts';
import { type Vec3, quatAxisAngle, quatRotate, v3 } from '../math.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const spineName = (i: number) => `Spine_${i + 1}`;

function layout(p: Params) {
  const n = Math.round(p.segments);
  const L = p.length;
  const headLen = L * 0.2;
  const tailLen = L * 0.12 * Math.max(0.3, p.tailFin);
  const bodyLen = L - headLen - (p.tailFin > 0 ? tailLen * 0.5 : 0);
  const seg = bodyLen / n;
  const y = Math.max(p.bodyHeight * 1.2, 0.05);
  const z0 = L / 2;
  return { n, L, headLen, tailLen, seg, y, z0, H: p.bodyHeight, W: p.bodyWidth };
}

/** 몸 굵기 모양: 앞쪽 1/3에서 가장 굵고 꼬리로 가늘어짐 */
const profile = (s: number) => Math.max(0.12, Math.sin(Math.PI * Math.min(1, 0.18 + 0.82 * s)) ** 0.75);

export const spineWaveTemplate: TemplateDef = {
  id: 'spineWave',
  label: '척추 파동',
  examples: '물고기',
  bindPose: 'rest',
  floats: true,
  params: [
    { key: 'segments', label: '척추 마디 수', unit: 'count', min: 4, max: 16, step: 1, default: 8 },
    { key: 'length', label: '몸 길이', unit: 'm', min: 0.1, max: 3, step: 0.01, default: 0.6 },
    { key: 'bodyHeight', label: '몸 높이 (등~배)', unit: 'm', min: 0.03, max: 1.2, step: 0.005, default: 0.17 },
    { key: 'bodyWidth', label: '몸 두께 (좌우)', unit: 'm', min: 0.02, max: 0.8, step: 0.005, default: 0.075 },
    { key: 'tailFin', label: '꼬리지느러미 (0=없음)', unit: 'ratio', min: 0, max: 2, step: 0.05, default: 1 },
    { key: 'pectoralFin', label: '가슴지느러미 (0=없음)', unit: 'ratio', min: 0, max: 1.5, step: 0.05, default: 0.6 },
  ],
  palette: [
    { key: 'body', label: '몸', default: '#5b86a8' },
    { key: 'accent', label: '배·지느러미', default: '#e6d6a2' },
  ],
  clips: () => [{ name: 'Swim', mode: 'swim', period: 1 }, { name: 'Idle', mode: 'idle', period: 3 }],
  modes: () => [{ mode: 'still', label: '정지' }, { mode: 'swim', label: '헤엄' }, { mode: 'idle', label: '쉬기' }],
  validate(p) {
    return p.bodyHeight > p.length * 0.9 ? ['몸 높이가 몸 길이에 비해 큽니다. bodyHeight를 length의 0.9배 이하로 하세요.'] : [];
  },
  build(p: Params, colors: Colors) {
    const L = layout(p);
    const bones: Bone[] = [makeBone('Head', null, [0, L.y, L.z0], [0, L.y, L.z0 - L.headLen])];
    const specs: PartSpec[] = [];
    specs.push({ id: 'Head_0', bone: 'Head', shape: 'ellipsoid', offset: [0, L.headLen * 0.55, 0], size: [L.W * 0.45, L.headLen * 0.62, L.H * 0.42], color: colors.body, k: L.H * 0.1 });
    // 본 로컬: +Y = 뒤(-Z), 로컬 Z는 월드 위(+Y) 쪽 → ellipsoid size [x=좌우, y=길이, z=위아래]
    for (const sx of [1, -1]) specs.push({ id: `Head_eye${sx > 0 ? 'L' : 'R'}`, bone: 'Head', shape: 'ellipsoid', offset: [sx * L.W * 0.36, L.headLen * 0.35, L.H * 0.1], size: [L.W * 0.1, L.W * 0.12, L.W * 0.12], color: colors.accent, k: 0.002, weightBand: 0.001 });
    let z = L.z0 - L.headLen;
    for (let i = 0; i < L.n; i++) {
      const name = spineName(i);
      bones.push(makeBone(name, i ? spineName(i - 1) : 'Head', [0, L.y, z], [0, L.y, z - L.seg]));
      const s = (i + 0.5) / L.n;
      const f = profile(s);
      specs.push({ id: `${name}_0`, bone: name, shape: 'ellipsoid', offset: [0, L.seg * 0.5, 0], size: [L.W * 0.5 * f, L.seg * 1.15, L.H * 0.5 * f], color: colors.body, k: Math.max(L.H * 0.3 * f, L.seg * 0.6), weightBand: L.seg * 0.35 });
      // 배(아랫면) 색
      specs.push({ id: `${name}_belly`, bone: name, shape: 'ellipsoid', offset: [0, L.seg * 0.5, -L.H * 0.2 * f], size: [L.W * 0.42 * f, L.seg * 1.1, L.H * 0.3 * f], color: colors.accent, k: Math.max(L.H * 0.2 * f, L.seg * 0.4), weightBand: L.seg * 0.3 });
      z -= L.seg;
    }
    const last = spineName(L.n - 1);
    if (p.tailFin > 0) {
      bones.push(makeBone('TailFin', last, [0, L.y, z], [0, L.y, z - L.tailLen]));
      specs.push({ id: 'TailFin_0', bone: 'TailFin', shape: 'roundBox', offset: [0, L.tailLen * 0.5, 0], size: [Math.max(0.003, L.W * 0.06), L.tailLen * 0.55, L.H * 0.55 * p.tailFin, Math.max(0.002, L.W * 0.05)], color: colors.accent, k: L.H * 0.06, weightBand: L.tailLen * 0.2 });
    }
    // 등지느러미
    const dorsal = spineName(Math.min(1, L.n - 1));
    specs.push({ id: `${dorsal}_dorsal`, bone: dorsal, shape: 'roundBox', offset: [0, L.seg * 0.5, L.H * 0.48], size: [Math.max(0.003, L.W * 0.05), L.seg * 0.9, L.H * 0.16, Math.max(0.002, L.W * 0.04)], color: colors.accent, k: L.H * 0.05, weightBand: L.seg * 0.2 });
    if (p.pectoralFin > 0) {
      const fl = L.H * 0.45 * p.pectoralFin;
      for (const [side, sx] of [['L', 1], ['R', -1]] as const) {
        const root: Vec3 = [sx * L.W * 0.3, L.y - L.H * 0.1, L.z0 - L.headLen * 0.55];
        const tip: Vec3 = v3.add(root, v3.scale(v3.norm([sx * 1, -0.35, -0.7]), fl));
        bones.push(makeBone(`Fin${side}`, 'Head', root, tip));
        specs.push({ id: `Fin${side}_0`, bone: `Fin${side}`, shape: 'ellipsoid', offset: [0, fl * 0.45, 0], size: [fl * 0.3, fl * 0.62, Math.max(0.003, L.W * 0.05)], color: colors.accent, k: L.W * 0.15, weightBand: fl * 0.08 });
      }
    }
    return { skeleton: { bones }, specs };
  },
  animator: (sk, p, plants) => new FishAnimator(sk, p, plants),
};

class FishAnimator implements Animator {
  readonly parents: Int32Array;
  private L: ReturnType<typeof layout>;
  private chain: number[];
  private head: number;
  private fins: number[];
  private plants: PlantLayer;
  constructor(private sk: Skeleton, p: Params, plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    this.L = layout(p);
    const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
    this.chain = [...Array.from({ length: this.L.n }, (_, i) => idx.get(spineName(i))!), ...(idx.has('TailFin') ? [idx.get('TailFin')!] : [])];
    this.head = idx.get('Head')!;
    this.fins = ['FinL', 'FinR'].map((n) => idx.get(n) ?? -1);
    this.plants = new PlantLayer(sk, plants, p.length);
  }

  poseAt(t: number, mode: string): Pose {
    const pose = emptyPose();
    if (mode === 'still') { this.plants.apply(pose, t); return pose; }
    const swim = mode === 'swim';
    const T = swim ? 1 : 3;
    const amp = swim ? 1 : 0.3;
    const L = this.L;
    // 머리: 작게 반대로 흔들림, 몸은 위아래로 조금 출렁임
    pose.rootOffset = [0, 0.04 * L.H * Math.sin((TAU * t) / T * 0.5), 0];
    pose.local.set(this.head, quatAxisAngle([0, 0, 1], 0.06 * amp * Math.sin((TAU * t) / T + Math.PI * 0.8)));
    const headQ = skinQOf(this.sk, pose, this.parents, this.head);
    const headT = v3.sub(v3.add(this.sk.bones[this.head].head, pose.rootOffset), quatRotate(headQ, this.sk.bones[this.head].head));
    const start = v3.add(quatRotate(headQ, this.sk.bones[this.chain[0]].head), headT);
    const pts: Vec3[] = [start];
    const n = this.chain.length;
    let s = 0;
    const total = this.chain.reduce((a, b) => a + v3.len(v3.sub(this.sk.bones[b].tail, this.sk.bones[b].head)), 0);
    const headDir = quatRotate(headQ, [0, 0, -1]);
    const baseYaw = Math.atan2(headDir[0], -headDir[2]);
    for (let k = 0; k < n; k++) {
      const b = this.sk.bones[this.chain[k]];
      const len = v3.len(v3.sub(b.tail, b.head));
      const sm = (s + len / 2) / total;
      s += len;
      const yaw = baseYaw + amp * (0.08 + 0.45 * sm * sm) * Math.sin((TAU * t) / T - TAU * sm * 0.9);
      pts.push(v3.add(pts[k], [Math.sin(yaw) * len, 0, -Math.cos(yaw) * len]));
    }
    aimChain(this.sk, pose, this.chain, pts, headQ);
    // 지느러미 젓기
    this.fins.forEach((f, i) => {
      if (f < 0) return;
      pose.local.set(f, quatAxisAngle([1, 0, 0], (swim ? 0.35 : 0.25) * Math.sin((TAU * t) / T * (swim ? 1 : 1) + i * Math.PI * 0.15)));
    });
    this.plants.apply(pose, t);
    return pose;
  }
}
