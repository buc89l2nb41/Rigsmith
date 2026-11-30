// 내보내기: 설계(사람형 매개변수 + 심은 본) → 메시 → 면 줄이기 → 웨이트·색 → 클립 굽기 → GLB.
// 표면 스타일(클레이, 도형풍 조각·이은)마다 메시·웨이트를 만드는 곳만 다르고, 뼈대·클립·extras는 같습니다.
// 보조 본 있는 판과 없는 판을 같은 메시로 함께 만듭니다.
import { FINGERS } from './humanoid.ts';
import { type BodyColors, type HumanoidParams, buildHumanoid, humanoidHeight } from './humanoid.ts';
import { handCellSize } from './checks/fingers.ts';
import { countComponents, decimate } from './decimate.ts';
import { type ClipSample, writeGlb } from './glb.ts';
import { type Quat, type Vec3, quatConj, quatMul, quatNorm, quatSlerp, v3 } from './math.ts';
import { type Mesh, extractMesh, meshVolume } from './mesh.ts';
import { MotionRig, type MotionMode } from './motion.ts';
import { prepareParts } from './parts.ts';
import type { PlantSpec } from './planted.ts';
import { plantBoneNames } from './planted.ts';
import { parentIndices, solvePose } from './pose.ts';
import type { Skeleton } from './skeleton.ts';
import { type SkinData, computeSkinData } from './skinning.ts';
import { colorAt, helperTriples, prepareWeights, weightsAt } from './weights.ts';
import { type Style, buildJoinedShared, buildPieces, flatten, joinedSkin, weldFlat } from './lowpoly.ts';

export interface ExportOptions {
  targetTriangles?: number;
  /** 몸 색(설계 JSON palette) */
  colors?: BodyColors;
  clipFps?: number;
  /** 표면 스타일(기본 클레이) */
  style?: Style;
}

export interface ExportVariant {
  helpers: boolean;
  fileName: string;
  glb: Uint8Array;
  bones: number;
  skin: SkinData;
}

export interface ExportResult {
  style: Style;
  mesh: Mesh;
  /** 정점색(선형 rgb) */
  colors: Float32Array;
  rawTriangles: number;
  cell: number;
  components: number;
  volumeM3: number;
  timings: Record<string, number>;
  variants: ExportVariant[];
}

const CLIPS: { name: string; mode: MotionMode; period: number }[] = [
  { name: 'Walk', mode: 'walk', period: 1.1 },
  { name: 'Breathe', mode: 'breathe', period: 4 },
];

/** 움직임을 한 주기 동안 굽습니다. 사슬 물리가 자리 잡도록 4초 뒤부터 잽니다. 끝 25%는 첫 프레임 쪽으로 섞어 이음매 없이 돌게 합니다. */
export function bakeClip(sk: Skeleton, plants: PlantSpec[], height: number, mode: MotionMode, period: number, fps: number, name: string): ClipSample {
  const rig = new MotionRig(sk, plants);
  const parents = parentIndices(sk);
  const N = Math.max(2, Math.round(period * fps));
  const t0 = 4;
  const locals: Quat[][] = [];
  const roots: Vec3[] = [];
  const heads: Vec3[][] = [];
  // IK 타깃 본은 손끝(Hand 꼬리)·발목(LowerLeg 꼬리)을 따라 움직입니다.
  const ikFollow: [number, number][] = [];
  sk.bones.forEach((b, i) => {
    const m = /^(Left|Right)(Hand|Foot)IK$/.exec(b.name);
    if (!m) return;
    const src = sk.bones.findIndex((x) => x.name === (m[2] === 'Hand' ? `${m[1]}Hand` : `${m[1]}LowerLeg`));
    if (src >= 0) ikFollow.push([i, src]);
  });
  const times: number[] = [];
  const rootIdx = parents.findIndex((p) => p < 0);
  for (let k = 0; k <= N; k++) {
    const t = (period * k) / N;
    times.push(t);
    const ps = solvePose(sk, rig.poseAt(t0 + t, { mode, armsDown: 1, height }), parents);
    locals.push(ps.worldRot.map((w, i) => (parents[i] < 0 ? w : quatNorm(quatMul(quatConj(ps.worldRot[parents[i]]), w)))));
    roots.push(ps.head[rootIdx]);
    const h = ps.head.slice();
    for (const [ik, src] of ikFollow) h[ik] = ps.tail[src];
    heads.push(h);
  }
  const start = Math.floor(N * 0.75);
  for (let k = start; k <= N; k++) {
    const a = (k - start) / (N - start);
    const s = a * a * (3 - 2 * a);
    locals[k] = locals[k].map((q, i) => quatSlerp(q, locals[0][i], s));
    roots[k] = v3.add(roots[k], v3.scale(v3.sub(roots[0], roots[k]), s));
    heads[k] = heads[k].map((hh, i) => v3.add(hh, v3.scale(v3.sub(heads[0][i], hh), s)));
  }
  const frames = locals.map((loc, k) => {
    const world: Quat[] = new Array(loc.length);
    loc.forEach((q, i) => { world[i] = parents[i] < 0 ? q : quatNorm(quatMul(world[parents[i]], q)); });
    return { worldRot: world, rootHead: roots[k], heads: heads[k] };
  });
  return { name, times, frames, movingBones: ikFollow.map(([ik]) => ik) };
}

const isHandBone = (n: string) => /(Hand|Proximal|Intermediate|Distal)$/.test(n) && FINGERS.some((f) => n.includes(f) || n.endsWith('Hand'));

export function exportHumanoid(params: HumanoidParams, planted: PlantSpec[], baseName: string, opt: ExportOptions = {}): ExportResult {
  const timings: Record<string, number> = {};
  const tick = (() => { let last = performance.now(); return (k: string) => { const n = performance.now(); timings[k] = (n - last) / 1000; last = n; }; })();
  const style: Style = opt.style ?? 'clay';
  const withH = buildHumanoid(params, planted, true, opt.colors);
  const noH = buildHumanoid(params, planted, false, opt.colors);
  const pps = prepareParts(withH.parts);
  const namesH = withH.skeleton.bones.map((b) => b.name);
  // 격자: 손 격자 2칸(손가락 분리 검사가 요구하는 최소 틈)과 같게 둡니다.
  const cell = 2 * handCellSize(params.fingerThickness);
  let mesh: Mesh;
  let colors: Float32Array;
  let rawTriangles: number;
  let skinFor: (b: typeof withH) => SkinData;
  let solid: Mesh; // 덩어리 수·부피를 잴 공유 정점 메시
  if (style === 'clay') {
    const raw = extractMesh(pps, { cell });
    rawTriangles = raw.indices.length / 3;
    tick('mesh');
    // 손·손가락 정점은 덜 줄입니다.
    const wRaw = prepareWeights(pps, namesH, withH.skeleton);
    const nRaw = raw.positions.length / 3;
    const importance = new Float32Array(nRaw).fill(1);
    const scratch = new Float64Array(pps.length);
    for (let i = 0; i < nRaw; i++) {
      const vw = weightsAt(wRaw, [raw.positions[i * 3], raw.positions[i * 3 + 1], raw.positions[i * 3 + 2]], scratch);
      if (vw.ownerBone >= 0 && isHandBone(namesH[vw.ownerBone])) importance[i] = 8;
    }
    const m = decimate(raw, { targetTriangles: opt.targetTriangles ?? 40000, importance });
    tick('decimate');
    const nV = m.positions.length / 3;
    colors = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) colors.set(colorAt(pps, [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]]), i * 3);
    tick('colors');
    mesh = m;
    solid = m;
    skinFor = (b) => computeSkinData(m, prepareWeights(pps, b.skeleton.bones.map((x) => x.name), b.skeleton), b.helpers ? helperTriples(b.skeleton) : []);
  } else if (style === 'lowpolyPieces') {
    // 조각 방식: 같은 부품 목록이라 메시는 한 번만 만들고, 본 번호만 판마다 다시 맞춥니다.
    const pc = buildPieces(withH.parts, namesH);
    rawTriangles = pc.flat.mesh.indices.length / 3;
    tick('mesh');
    mesh = pc.flat.mesh;
    colors = pc.flat.colors;
    solid = weldFlat(mesh);
    skinFor = (b) => buildPieces(b.parts, b.skeleton.bones.map((x) => x.name)).skin;
  } else {
    const wH = prepareWeights(pps, namesH, withH.skeleton);
    const j = buildJoinedShared(pps, wH, namesH, params.fingerThickness, { targetTriangles: opt.targetTriangles });
    rawTriangles = j.rawTriangles;
    tick('meshAndDecimate');
    const flat = flatten(j.shared, pps);
    tick('colors');
    mesh = flat.mesh;
    colors = flat.colors;
    solid = j.shared;
    skinFor = (b) => joinedSkin(j.shared, flat, prepareWeights(pps, b.skeleton.bones.map((x) => x.name), b.skeleton), b.helpers ? helperTriples(b.skeleton) : []);
  }
  // 조각 방식은 부품끼리 겹치므로 부피는 조각 부피의 합(겹친 만큼 큼)입니다.
  const volumeM3 = meshVolume(solid.positions, solid.indices);
  const fps = opt.clipFps ?? 30;

  const variants: ExportVariant[] = [];
  for (const b of [withH, noH]) {
    const names = b.skeleton.bones.map((x) => x.name);
    const skin = skinFor(b);
    const clips = CLIPS.map((c) => bakeClip(b.skeleton, planted, humanoidHeight(params), c.mode, c.period, fps, c.name));
    const nodeExtras = b.skeleton.bones.map((bn) => {
      if (bn.drive) return { rigsmith: { drive: { source: bn.drive.source, factor: bn.drive.factor } } };
      const plant = planted.find((s) => plantBoneNames(s)[0] === bn.name);
      if (plant) return { rigsmith: { plant: plant.name, motion: plant.motion } };
      return undefined;
    });
    const glb = writeGlb({
      name: baseName,
      skeleton: b.skeleton,
      mesh,
      skin,
      colors,
      clips,
      nodeExtras,
      extras: {
        rigsmith: {
          version: 1,
          template: 'humanoid',
          style,
          units: 'm',
          up: '+Y',
          forward: '+Z',
          bindPose: 'T',
          helpers: b.helpers,
          params,
          heightM: Math.round(humanoidHeight(params) * 1e4) / 1e4,
          // 질량 = 메시 부피 × 1000kg/m³(물과 같은 밀도로 가정)
          massKg: Math.round(volumeM3 * 1000 * 100) / 100,
          volumeM3: Math.round(volumeM3 * 1e6) / 1e6,
          motion: {
            clips: CLIPS.map((c) => ({ name: c.name, mode: c.mode, period: c.period, fps })),
            plants: planted.map((s) => ({ name: s.name, parent: s.parent, bones: plantBoneNames(s), motion: s.motion })),
            helpers: b.skeleton.bones.filter((x) => x.drive).map((x) => ({ bone: x.name, source: x.drive!.source, factor: x.drive!.factor })),
          },
          groundContacts: ['LeftToes', 'RightToes', 'LeftFoot', 'RightFoot'],
        },
      },
    });
    variants.push({ helpers: b.helpers, fileName: `${baseName}${b.helpers ? '' : '_noHelpers'}.glb`, glb, bones: names.length, skin });
    tick(b.helpers ? 'variantHelpers' : 'variantNoHelpers');
  }
  return { style, mesh, colors, rawTriangles, cell, components: countComponents(solid), volumeM3, timings, variants };
}
