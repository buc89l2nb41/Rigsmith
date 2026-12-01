// 가지 틀: 줄기에서 가지가 갈라지고 그 가지가 다시 갈라지는 계층. 뿔, 산호, 나무 모양 생물, 날개 뼈대.
// 본: Trunk(루트, 바닥에서 위로) → B1, B2, …(첫 갈래) → B1_1, B1_2, …(둘째 갈래)
// 움직임: 계층을 따라 늦게 전해지는 흔들림(바람)과, 가지를 벌렸다 오므리는 펄럭임. 부모 회전이 자식에 쌓입니다.
import { type Animator, type Colors, type Params, PlantLayer, type TemplateDef, parentIndices } from '../creature.ts';
import { type Vec3, quatAxisAngle, quatConj, quatRotate, v3 } from '../math.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const GOLDEN = 2.39996;

interface Node { name: string; parent: string | null; head: Vec3; tail: Vec3; depth: number; index: number; r0: number; r1: number }

function grow(p: Params): Node[] {
  const nb = Math.round(p.branches);
  const depth = Math.round(p.depth);
  const spread = (p.spread * Math.PI) / 180;
  const nodes: Node[] = [];
  const trunkR = p.radius;
  nodes.push({ name: 'Trunk', parent: null, head: [0, 0, 0], tail: [0, p.length, 0], depth: 0, index: 0, r0: trunkR, r1: trunkR * Math.sqrt(p.radiusRatio) });
  const rec = (parent: Node, dir: Vec3, len: number, r: number, d: number, name: string) => {
    if (d > depth) return;
    for (let j = 0; j < nb; j++) {
      const az = (TAU * j) / nb + d * GOLDEN;
      // dir에 수직인 축 하나를 정하고, 그 축으로 spread만큼 기울인 뒤 dir 축으로 az만큼 돌립니다.
      const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const perp = v3.norm(v3.cross(dir, ref));
      const tilted = quatRotate(quatAxisAngle(perp, spread), dir);
      const cd = v3.norm(quatRotate(quatAxisAngle(dir, az), tilted));
      const nm = `${name}${name === 'B' ? '' : '_'}${j + 1}`;
      const head = parent.tail;
      const tail = v3.add(head, v3.scale(cd, len));
      const node: Node = { name: nm, parent: parent.name, head, tail, depth: d, index: j, r0: r, r1: r * Math.sqrt(p.radiusRatio) };
      nodes.push(node);
      rec(node, cd, len * p.lengthRatio, r * p.radiusRatio, d + 1, nm);
    }
  };
  rec(nodes[0], [0, 1, 0], p.length * p.lengthRatio, trunkR * p.radiusRatio, 1, 'B');
  return nodes;
}

export function branchBoneCount(p: Params): number {
  const nb = Math.round(p.branches), d = Math.round(p.depth);
  let n = 1, layer = 1;
  for (let i = 0; i < d; i++) { layer *= nb; n += layer; }
  return n;
}

export const branchTemplate: TemplateDef = {
  id: 'branch',
  label: '가지',
  examples: '뿔, 산호, 나무 모양 생물',
  bindPose: 'rest',
  params: [
    { key: 'branches', label: '한 곳에서 갈라지는 수', unit: 'count', min: 2, max: 5, step: 1, default: 3 },
    { key: 'depth', label: '갈라지는 깊이', unit: 'count', min: 1, max: 4, step: 1, default: 3 },
    { key: 'length', label: '줄기 길이', unit: 'm', min: 0.1, max: 2.5, step: 0.01, default: 0.6 },
    { key: 'lengthRatio', label: '가지 길이 비율', unit: 'ratio', min: 0.4, max: 0.95, step: 0.01, default: 0.72 },
    { key: 'radius', label: '줄기 굵기 (반지름)', unit: 'm', min: 0.01, max: 0.3, step: 0.002, default: 0.06 },
    { key: 'radiusRatio', label: '가지 굵기 비율', unit: 'ratio', min: 0.4, max: 0.9, step: 0.01, default: 0.62 },
    { key: 'spread', label: '벌어짐 (도)', unit: 'deg', min: 10, max: 80, step: 1, default: 38 },
  ],
  palette: [
    { key: 'body', label: '줄기·가지', default: '#8a6a4f' },
    { key: 'accent', label: '끝(싹·뿔끝)', default: '#9fc27a' },
  ],
  clips: () => [{ name: 'Sway', mode: 'sway', period: 4 }, { name: 'Flap', mode: 'flap', period: 1.2 }],
  modes: () => [{ mode: 'still', label: '정지' }, { mode: 'sway', label: '흔들림' }, { mode: 'flap', label: '펄럭임' }],
  validate(p) {
    const n = branchBoneCount(p);
    return n > 120 ? [`본이 ${n}개입니다. branches^depth를 줄여 120개 이하로 하세요(예: depth를 한 단계 낮춤).`] : [];
  },
  build(p: Params, colors: Colors) {
    const nodes = grow(p);
    const bones: Bone[] = nodes.map((n) => makeBone(n.name, n.parent, n.head, n.tail));
    const maxDepth = Math.round(p.depth);
    const specs: PartSpec[] = [];
    // 바닥 받침
    specs.push({ id: 'Trunk_base', bone: 'Trunk', shape: 'ellipsoid', offset: [0, p.radius * 0.25, 0], size: [p.radius * 1.9, p.radius * 0.5, p.radius * 1.9], color: colors.body, k: p.radius * 0.5 });
    for (const n of nodes) {
      const len = v3.len(v3.sub(n.tail, n.head));
      const b = Math.max(n.r1, n.r0 - 0.9 * len);
      specs.push({ id: `${n.name}_0`, bone: n.name, shape: 'roundCone', offset: [0, 0, 0], size: [len, n.r0, b], color: n.depth === maxDepth ? colors.accent : colors.body, k: n.depth === 0 ? n.r0 * 0.4 : n.r0 * 0.8, weightBand: n.r0 * 0.35 });
    }
    return { skeleton: { bones }, specs };
  },
  animator: (sk, p, plants) => new BranchAnimator(sk, p, plants),
};

class BranchAnimator implements Animator {
  readonly parents: Int32Array;
  private depth: number[];
  private order: number[];
  private plants: PlantLayer;
  constructor(private sk: Skeleton, p: Params, plants: PlantSpec[]) {
    this.parents = parentIndices(sk);
    const byName = new Map(grow(p).map((n) => [n.name, n]));
    this.depth = sk.bones.map((b) => byName.get(b.name)?.depth ?? -1);
    this.order = sk.bones.map((b) => byName.get(b.name)?.index ?? 0);
    this.plants = new PlantLayer(sk, plants, p.length);
  }

  poseAt(t: number, mode: string): Pose {
    const pose = emptyPose();
    if (mode !== 'still') {
      const sway = mode === 'sway';
      const T = sway ? 4 : 1.2;
      this.sk.bones.forEach((b, i) => {
        const d = this.depth[i];
        if (d < 0) return;
        if (sway) {
          // 바람: 같은 방향(+X)으로 휘되 깊을수록 늦고 크게, 가지마다 조금씩 다른 떨림
          const ang = (0.04 + 0.05 * d) * Math.sin((TAU * t) / T - 0.7 * d) + 0.025 * d * Math.sin((TAU * t) / (T * 0.37) + this.order[i] * 1.7 + d);
          const axisWorld: Vec3 = [0, 0, 1];
          pose.local.set(i, quatAxisAngle(quatRotate(quatConj(b.rotation), axisWorld), -ang));
        } else if (d > 0) {
          // 펄럭임: 가지를 부모 축에서 벌렸다 오므림(부모 쪽에서 먼저)
          const pb = this.sk.bones[this.parents[i]];
          const pd = v3.norm(v3.sub(pb.tail, pb.head));
          const cd = v3.norm(v3.sub(b.tail, b.head));
          const axis = v3.cross(pd, cd);
          if (v3.len(axis) < 1e-6) return;
          const ang = 0.35 * Math.sin((TAU * t) / T - 0.6 * d) / d;
          pose.local.set(i, quatAxisAngle(quatRotate(quatConj(b.rotation), v3.norm(axis)), ang));
        }
      });
    }
    this.plants.apply(pose, t);
    return pose;
  }
}
