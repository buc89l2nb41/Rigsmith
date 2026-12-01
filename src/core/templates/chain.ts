// 사슬 틀: 뱀(누운 사슬, 옆으로 구불거리며 기기) 또는 촉수 하나(선 사슬, XPBD로 출렁임).
// 뱀: 머리(Head)가 앞(+Z), 몸 마디 Seg_1..N이 뒤(-Z)로 이어집니다. 루트는 Head입니다.
// 촉수: 바닥의 Seg_1에서 위(+Y)로 이어집니다. 루트는 Seg_1입니다.
import { type Animator, type ChainState, type Colors, type Params, PlantLayer, SimClock, type TemplateDef, aimChain, skinQOf, initChain, parentIndices, stepChain } from '../creature.ts';
import { type Vec3, quatAxisAngle, quatRotate, v3 } from '../math.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const segName = (i: number) => `Seg_${i + 1}`;

function layout(p: Params) {
  const n = Math.round(p.segments);
  const r0 = p.radius;
  const r1 = Math.max(0.003, r0 * (1 - p.taper));
  const upright = p.upright >= 0.5;
  const headR = upright ? 0 : r0 * p.headSize;
  const headLen = headR > 0 ? headR * 1.6 : 0;
  const bodyLen = Math.max(0.05, p.length - headLen);
  return { n, r0, r1, upright, headR, headLen, bodyLen, seg: bodyLen / n };
}

export const chainTemplate: TemplateDef = {
  id: 'chain',
  label: '사슬',
  examples: '뱀(누움), 촉수 하나(섬)',
  bindPose: 'rest',
  params: [
    { key: 'segments', label: '마디 수', unit: 'count', min: 4, max: 24, step: 1, default: 12 },
    { key: 'length', label: '전체 길이', unit: 'm', min: 0.3, max: 4, step: 0.01, default: 1.6 },
    { key: 'radius', label: '굵기 (뿌리 반지름)', unit: 'm', min: 0.01, max: 0.15, step: 0.001, default: 0.045 },
    { key: 'taper', label: '끝으로 가늘어짐', unit: 'ratio', min: 0, max: 0.9, step: 0.01, default: 0.75 },
    { key: 'headSize', label: '머리 크기 (굵기 배율, 0=없음)', unit: 'ratio', min: 0, max: 2.5, step: 0.05, default: 1.35, note: '누운 사슬(뱀)에만 씁니다' },
    { key: 'upright', label: '세우기 (0=뱀, 1=촉수)', unit: 'flag', min: 0, max: 1, step: 1, default: 0 },
  ],
  palette: [
    { key: 'body', label: '몸', default: '#7f9a5a' },
    { key: 'accent', label: '무늬·배', default: '#d8c98c' },
  ],
  clips: (p) => (p.upright >= 0.5
    ? [{ name: 'Sway', mode: 'sway', period: 3 }, { name: 'Idle', mode: 'idle', period: 4 }]
    : [{ name: 'Slither', mode: 'slither', period: 1.4 }, { name: 'Idle', mode: 'idle', period: 4 }]),
  modes: (p) => [{ mode: 'still', label: '정지' }, ...(p.upright >= 0.5 ? [{ mode: 'sway', label: '출렁임' }] : [{ mode: 'slither', label: '기기' }]), { mode: 'idle', label: '쉬기' }],
  build(p: Params, colors: Colors) {
    const L = layout(p);
    const bones: Bone[] = [];
    const specs: PartSpec[] = [];
    const rAt = (i: number) => L.r0 + (L.r1 - L.r0) * (i / L.n);
    if (L.upright) {
      let y = 0;
      for (let i = 0; i < L.n; i++) {
        bones.push(makeBone(segName(i), i ? segName(i - 1) : null, [0, y, 0], [0, y + L.seg, 0]));
        y += L.seg;
      }
      specs.push({ id: 'Seg_1_base', bone: segName(0), shape: 'ellipsoid', offset: [0, L.r0 * 0.2, 0], size: [L.r0 * 1.7, L.r0 * 0.45, L.r0 * 1.7], color: colors.accent, k: L.r0 * 0.4, weightBand: L.r0 * 0.3 });
    } else {
      const y = L.r0;
      const z0 = p.length / 2;
      if (L.headR > 0) bones.push(makeBone('Head', null, [0, y, z0], [0, y, z0 - L.headLen]));
      let z = z0 - L.headLen;
      for (let i = 0; i < L.n; i++) {
        bones.push(makeBone(segName(i), i ? segName(i - 1) : (L.headR > 0 ? 'Head' : null), [0, y, z], [0, y, z - L.seg]));
        z -= L.seg;
      }
      if (L.headR > 0) {
        specs.push({ id: 'Head_0', bone: 'Head', shape: 'ellipsoid', offset: [0, L.headLen * 0.45, 0], size: [L.headR * 0.95, L.headLen * 0.62, L.headR * 0.7], color: colors.body, k: L.r0 * 0.5 });
        // 눈 두 개(무늬 색)
        for (const sx of [1, -1]) specs.push({ id: `Head_eye${sx > 0 ? 'L' : 'R'}`, bone: 'Head', shape: 'ellipsoid', offset: [sx * L.headR * 0.62, L.headLen * 0.3, L.headR * 0.38], size: [L.headR * 0.2, L.headR * 0.2, L.headR * 0.2], color: colors.accent, k: L.headR * 0.05, weightBand: 0.001 });
      }
    }
    for (let i = 0; i < L.n; i++) {
      const a = rAt(i), b = Math.max(rAt(i + 1), a - 0.9 * L.seg);
      specs.push({ id: `${segName(i)}_0`, bone: segName(i), shape: 'roundCone', offset: [0, 0, 0], size: [L.seg, a, b], color: i % 3 === 1 && !L.upright ? colors.accent : colors.body, k: 0.5 * a, weightBand: 0.35 * a });
    }
    return { skeleton: { bones }, specs };
  },
  animator: (sk, p, plants) => new ChainAnimator(sk, p, plants),
};

class ChainAnimator implements Animator {
  readonly parents: Int32Array;
  private L: ReturnType<typeof layout>;
  private segs: number[];
  private headIdx: number;
  private clock = new SimClock();
  private st: ChainState | null = null;
  private plants: PlantLayer;
  colliders: { c: Vec3; r: number }[] = [];
  constructor(private sk: Skeleton, p: Params, plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    this.L = layout(p);
    const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
    this.segs = Array.from({ length: this.L.n }, (_, i) => idx.get(segName(i))!);
    this.headIdx = idx.get('Head') ?? -1;
    this.plants = new PlantLayer(sk, plants, p.length);
  }

  private restPoints(): Vec3[] {
    return [this.sk.bones[this.segs[0]].head, ...this.segs.map((b) => this.sk.bones[b].tail)];
  }

  poseAt(t: number, mode: string): Pose {
    const pose = emptyPose();
    if (this.L.upright) this.tentacle(pose, t, mode);
    else this.snake(pose, t, mode);
    this.plants.apply(pose, t);
    return pose;
  }

  /** 뱀: 몸을 따라 흐르는 옆 파동. 머리는 거의 앞을 보고, 뒤로 갈수록 크게 흔듭니다(제자리). */
  private snake(pose: Pose, t: number, mode: string) {
    if (mode === 'still') return;
    const { n, seg } = this.L;
    const slither = mode === 'slither';
    const T = slither ? 1.4 : 4;
    const wavelength = slither ? 0.55 : 0.8; // 몸 길이 대비 파장
    const pts: Vec3[] = [this.sk.bones[this.segs[0]].head];
    let dir: Vec3 = [0, 0, -1];
    const headYaw = slither ? 0.12 * Math.sin((TAU * t) / T + 0.6) : 0.05 * Math.sin((TAU * t) / T);
    const headLift = mode === 'idle' ? 0.08 * (0.5 + 0.5 * Math.sin((TAU * t) / T)) : 0;
    if (this.headIdx >= 0) {
      const hb = this.sk.bones[this.headIdx];
      const hd = quatRotate(quatAxisAngle([0, 1, 0], headYaw), v3.norm(v3.sub(hb.tail, hb.head)));
      const lift = quatRotate(quatAxisAngle([1, 0, 0], headLift), hd);
      aimChain(this.sk, pose, [this.headIdx], [hb.head, v3.add(hb.head, lift)], [0, 0, 0, 1]);
    }
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) / n;
      const amp = slither ? 0.25 + 0.55 * s : 0.06 + 0.08 * s;
      const yaw = amp * Math.sin((TAU * t) / T - (TAU * s) / wavelength);
      dir = [Math.sin(yaw), 0, -Math.cos(yaw)];
      pts.push(v3.add(pts[i], v3.scale(dir, seg)));
    }
    // 각 마디의 방향은 이웃 점 차이로(머리 본이 이미 돌았으면 그 자세를 부모로)
    aimChain(this.sk, pose, this.segs, pts, this.headIdx >= 0 ? skinQOf(this.sk, pose, this.parents, this.headIdx) : [0, 0, 0, 1]);
  }

  /** 촉수: XPBD 사슬. 쉬는 모양(곧게 위)을 시간에 따라 휘게 해서 끌고, 중력·땅과 부딪힘이 더해집니다. */
  private tentacle(pose: Pose, t: number, mode: string) {
    if (mode === 'still' && !this.colliders.length) return;
    const { n, seg, r0, r1 } = this.L;
    const rest = this.restPoints();
    const lens = Array(n).fill(seg);
    const radii = rest.map((_, k) => r0 + (r1 - r0) * (k / n));
    const T = mode === 'sway' ? 3 : 4;
    const A = mode === 'sway' ? 0.55 : 0.18;
    const dirsAt = (time: number): Vec3[] => Array.from({ length: n }, (_, k) => {
      const s = (k + 0.5) / n;
      const bend = A * s * Math.sin((TAU * time) / T - 2.2 * s);
      const side = 0.6 * A * s * Math.sin((TAU * time) / T * 0.5 + 1.3 - 1.7 * s);
      return v3.norm([Math.sin(bend), Math.cos(bend) * Math.cos(side), Math.sin(side)]);
    });
    this.clock.advance(t, () => { this.st = null; }, (time) => {
      if (!this.st) this.st = initChain(rest);
      // 쉬는 방향을 누적 각으로 만들어(뿌리부터 휨이 쌓이게) 끌어당깁니다.
      stepChain(this.st, rest[0], dirsAt(time), { lens, radii, bendCompliance: 2e-4, damping: 0.04, gravity: 0.25, ground: 0, spheres: this.colliders });
    });
    if (!this.st) this.st = initChain(rest);
    aimChain(this.sk, pose, this.segs, this.st.pos, [0, 0, 0, 1]);
  }
}

