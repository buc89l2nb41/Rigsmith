// 내보내기: 설계(틀 매개변수 + 심은 본) → 메시 → 면 줄이기 → 웨이트·색 → 클립 굽기 → GLB.
// 표면 스타일(클레이, 로우폴리 부품별·한 덩어리)마다 메시·웨이트를 만드는 곳만 다르고, 뼈대·클립·extras는 같습니다.
// 사람형은 보조 본 있는 판과 없는 판을 같은 메시로 함께 만들고, 비사람형은 한 판만 만듭니다.
import { FINGERS } from './humanoid.ts';
import { type BodyColors, DEFAULT_COLORS, type HumanoidParams } from './humanoid.ts';
import type { Animator, Colors, CreatureBuild, PartEdit, Params, TemplateId } from './creature.ts';
import { buildCreature, templateOf } from './templates/index.ts';
import { transferWeights } from './generated.ts';
import type { PreparedPart } from './parts.ts';
import { handCellSize } from './checks/fingers.ts';
import { countComponents, decimate } from './decimate.ts';
import { type ClipSample, writeGlb } from './glb.ts';
import { type Quat, type Vec3, quatConj, quatMul, quatNorm, quatSlerp, v3 } from './math.ts';
import { type Mesh, extractMesh, meshVolume } from './mesh.ts';
import { prepareParts } from './parts.ts';
import { type MotionSpec, withMotions } from './customMotion.ts';
import { profileMinThickness, profileVolume } from './profile.ts';
import type { PlantSpec } from './planted.ts';
import { plantBoneNames } from './planted.ts';
import { solvePose } from './pose.ts';
import type { Skeleton } from './skeleton.ts';
import { type SkinData, computeSkinData } from './skinning.ts';
import { colorAt, helperTriples, prepareWeights, weightsAt } from './weights.ts';
import { type Style, buildJoinedShared, buildPieces, flatten, joinedSkin, weldFlat } from './lowpoly.ts';

export interface ExportOptions {
  targetTriangles?: number;
  /** 몸 색(설계 JSON palette, 선형 rgb) */
  colors?: BodyColors | Colors;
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
  template: TemplateId;
  style: Style;
  mesh: Mesh;
  /** 정점색(선형 rgb) */
  colors: Float32Array;
  rawTriangles: number;
  cell: number;
  components: number;
  volumeM3: number;
  massKg: number;
  /** 질량 중심(바인드 자세, m) */
  centerOfMass: Vec3;
  /** 바닥(y=0) 위 크기 [가로 x, 높이 y, 앞뒤 z] (m) */
  sizeM: Vec3;
  timings: Record<string, number>;
  variants: ExportVariant[];
}

/** 움직임을 한 주기 동안 굽습니다. 사슬 물리가 자리 잡도록 4초 뒤부터 잽니다. 끝 25%는 첫 프레임 쪽으로 섞어 이음매 없이 돌게 합니다. */
export function bakeClip(sk: Skeleton, makeAnimator: () => Animator, mode: string, period: number, fps: number, name: string): ClipSample {
  const rig = makeAnimator();
  const parents = rig.parents;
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
    const ps = solvePose(sk, rig.poseAt(t0 + t, mode, { armsDown: 1 }), parents);
    locals.push(ps.worldRot.map((w, i) => (parents[i] < 0 ? w : quatNorm(quatMul(quatConj(ps.worldRot[parents[i]]), w)))));
    roots.push(ps.head[rootIdx]);
    const h = ps.head.slice();
    for (const [ik, src] of ikFollow) h[ik] = ps.tail[src];
    heads.push(h);
  }
  // 끝 프레임이 첫 프레임과 다르면(물리 사슬처럼 주기가 딱 맞지 않으면) 마지막 1/4을 첫 프레임 쪽으로 섞어 고리를 닫습니다.
  // 이미 같으면 섞지 않습니다(섞으면 주기가 맞는 움직임의 끝부분이 쓸데없이 바뀜).
  const closed = locals[N].every((q, i) => Math.abs(q[0] * locals[0][i][0] + q[1] * locals[0][i][1] + q[2] * locals[0][i][2] + q[3] * locals[0][i][3]) > 1 - 1e-9) && v3.len(v3.sub(roots[N], roots[0])) < 1e-7;
  const start = closed ? N + 1 : Math.floor(N * 0.75);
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

export interface CreatureInput {
  template: TemplateId;
  params: Params;
  plants: PlantSpec[];
  colors: Colors;
  style?: Style;
  /** 자유 부품(설계 JSON parts) */
  parts?: PartEdit[];
  /** style "generated"의 원본 메시 */
  source?: { mesh: Mesh; colors: Float32Array; foldFingers: boolean };
  /** 사용자 움직임(클립을 더 굽습니다) */
  motions?: MotionSpec[];
}

/** 부품 하나의 대략 부피(m³). 겹친 부분은 따로 셉니다(본별 질량 비율에만 씁니다). */
function partVolume(pp: PreparedPart): number {
  const s = pp.part.size;
  switch (pp.part.shape) {
    case 'capsule': return Math.PI * s[1] * s[1] * s[0] + (4 / 3) * Math.PI * s[1] ** 3;
    case 'ellipsoid': return (4 / 3) * Math.PI * s[0] * s[1] * s[2];
    case 'roundCone': return (Math.PI * s[0] * (s[1] * s[1] + s[1] * s[2] + s[2] * s[2])) / 3 + (2 / 3) * Math.PI * (s[1] ** 3 + s[2] ** 3);
    case 'roundBox': return 8 * s[0] * s[1] * s[2];
    case 'profile': return profileVolume(s);
  }
}

/** 메시 격자: 사람형은 손 격자 2칸, 비사람형은 가장 가는 부품 반지름의 0.6배(몸 크기의 1/450보다 작지 않게, 1.5~12mm) */
export function meshCell(b: CreatureBuild, pps: PreparedPart[]): number {
  if (b.template === 'humanoid') return 2 * handCellSize((b.params as unknown as HumanoidParams).fingerThickness);
  let minR = Infinity;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const pp of pps) {
    const s = pp.part.size;
    const r = pp.part.shape === 'capsule' ? s[1] : pp.part.shape === 'roundCone' ? Math.min(s[1], s[2]) : pp.part.shape === 'profile' ? profileMinThickness(s) : Math.min(s[0], s[1], s[2]);
    if ((pp.part.weightBand ?? 1) > 0.0015) minR = Math.min(minR, r); // 눈 같은 장식(띠 폭 1mm)은 빼고
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], pp.bound.center[a] - pp.bound.radius); hi[a] = Math.max(hi[a], pp.bound.center[a] + pp.bound.radius); }
  }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return Math.min(0.012, Math.max(0.0015, extent / 450, 0.6 * minR));
}

/** 땅에 닿는 본: 가장 낮은 본 끝점에서 높이 1cm(또는 몸 높이의 5%) 안에 끝점이 있는 본 */
export function groundContactsOf(b: CreatureBuild, sizeY: number): string[] {
  if (b.template === 'humanoid') return ['LeftToes', 'RightToes', 'LeftFoot', 'RightFoot'];
  if (templateOf(b.template).floats) return [];
  const bones = b.skeleton.bones.filter((x) => !x.helper);
  const lowest = Math.min(...bones.map((x) => Math.min(x.head[1], x.tail[1])));
  const tol = Math.max(0.01, 0.05 * sizeY);
  return bones.filter((x) => Math.min(x.head[1], x.tail[1]) <= lowest + tol).map((x) => x.name);
}

/** 닫힌 메시의 부피 중심 */
function meshCentroid(m: Mesh): Vec3 {
  const P = m.positions, I = m.indices;
  let vol = 0;
  const c: Vec3 = [0, 0, 0];
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, d = I[t + 2] * 3;
    const v = (P[a] * (P[b + 1] * P[d + 2] - P[b + 2] * P[d + 1]) - P[a + 1] * (P[b] * P[d + 2] - P[b + 2] * P[d]) + P[a + 2] * (P[b] * P[d + 1] - P[b + 1] * P[d])) / 6;
    vol += v;
    for (let k = 0; k < 3; k++) c[k] += (v * (P[a + k] + P[b + k] + P[d + k])) / 4;
  }
  return vol > 1e-12 ? [c[0] / vol, c[1] / vol, c[2] / vol] : [0, 0, 0];
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

export function exportHumanoid(params: HumanoidParams, planted: PlantSpec[], baseName: string, opt: ExportOptions = {}): ExportResult {
  return exportCreature({ template: 'humanoid', params: params as unknown as Params, plants: planted, colors: (opt.colors ?? DEFAULT_COLORS) as unknown as Colors, style: opt.style }, baseName, opt);
}

export function exportCreature(input: CreatureInput, baseName: string, opt: ExportOptions = {}): ExportResult {
  const timings: Record<string, number> = {};
  const tick = (() => { let last = performance.now(); return (k: string) => { const n = performance.now(); timings[k] = (n - last) / 1000; last = n; }; })();
  const style: Style = input.style ?? opt.style ?? 'clay';
  const tpl = withMotions(templateOf(input.template), input.motions);
  const humanoid = input.template === 'humanoid';
  const builds = humanoid
    ? [buildCreature('humanoid', input.params, input.plants, input.colors, true, input.parts), buildCreature('humanoid', input.params, input.plants, input.colors, false, input.parts)]
    : [buildCreature(input.template, input.params, input.plants, input.colors, false, input.parts)];
  const withH = builds[0];
  const pps = prepareParts(withH.parts);
  const namesH = withH.skeleton.bones.map((b) => b.name);
  const cell = meshCell(withH, pps);
  let mesh: Mesh;
  let colors: Float32Array;
  let rawTriangles: number;
  let skinFor: (b: CreatureBuild) => SkinData;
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
    if (humanoid) for (let i = 0; i < nRaw; i++) {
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
  } else if (style === 'generated') {
    // 생성 메시: 겉모습은 원본 메시 그대로, 웨이트는 도형 대리 몸에서 옮겨 옵니다.
    if (!input.source) throw new Error('style "generated"에는 원본 메시가 필요합니다.');
    const src = input.source;
    rawTriangles = src.mesh.indices.length / 3;
    mesh = src.mesh;
    colors = src.colors;
    solid = src.mesh;
    tick('source');
    skinFor = (b) => transferWeights(src.mesh, b, src.foldFingers).skin;
  } else if (style === 'lowpolyPieces') {
    // 부품별 방식: 같은 부품 목록이라 메시는 한 번만 만들고, 본 번호만 판마다 다시 맞춥니다.
    const pc = buildPieces(withH.parts, namesH);
    rawTriangles = pc.flat.mesh.indices.length / 3;
    tick('mesh');
    mesh = pc.flat.mesh;
    colors = pc.flat.colors;
    solid = weldFlat(mesh);
    skinFor = (b) => buildPieces(b.parts, b.skeleton.bones.map((x) => x.name)).skin;
  } else {
    const wH = prepareWeights(pps, namesH, withH.skeleton);
    const j = buildJoinedShared(pps, wH, namesH, cell, { targetTriangles: opt.targetTriangles });
    rawTriangles = j.rawTriangles;
    tick('meshAndDecimate');
    const flat = flatten(j.shared, pps);
    tick('colors');
    mesh = flat.mesh;
    colors = flat.colors;
    solid = j.shared;
    skinFor = (b) => joinedSkin(j.shared, flat, prepareWeights(pps, b.skeleton.bones.map((x) => x.name), b.skeleton), b.helpers ? helperTriples(b.skeleton) : []);
  }
  // 부품별 방식은 부품끼리 겹치므로 부피는 조각 부피의 합(겹친 만큼 큼)입니다.
  const volumeM3 = meshVolume(solid.positions, solid.indices);
  // 질량 = 메시 부피 × 1000kg/m³(물과 같은 밀도로 가정)
  const massKg = volumeM3 * 1000;
  const centerOfMass = meshCentroid(solid);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < solid.positions.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], solid.positions[i + a]); hi[a] = Math.max(hi[a], solid.positions[i + a]); }
  const sizeM: Vec3 = [hi[0] - lo[0], hi[1], hi[2] - lo[2]];
  const fps = opt.clipFps ?? 30;
  const clipDefs = tpl.clips(input.params);

  const variants: ExportVariant[] = [];
  for (const b of builds) {
    const names = b.skeleton.bones.map((x) => x.name);
    const skin = skinFor(b);
    const clips = clipDefs.map((c) => bakeClip(b.skeleton, () => tpl.animator(b.skeleton, input.params, input.plants), c.mode, c.period, fps, c.name));
    const nodeExtras = b.skeleton.bones.map((bn) => {
      if (bn.drive) return { rigsmith: { drive: { source: bn.drive.source, factor: bn.drive.factor } } };
      const plant = input.plants.find((s) => plantBoneNames(s)[0] === bn.name);
      if (plant) return { rigsmith: { plant: plant.name, motion: plant.motion } };
      return undefined;
    });
    // 본별 질량: 부품 부피 비율로 나눕니다(겹침은 따로 셈). 합은 massKg입니다.
    const pv = new Map<string, number>();
    for (const pp of prepareParts(b.parts)) pv.set(pp.part.bone, (pv.get(pp.part.bone) ?? 0) + partVolume(pp));
    const pvSum = [...pv.values()].reduce((a, c) => a + c, 0) || 1;
    const boneMassKg = Object.fromEntries([...pv.entries()].map(([k, v]) => [k, Math.round(((massKg * v) / pvSum) * 1000) / 1000]));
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
          contract: 1,
          template: input.template,
          style,
          units: 'm',
          up: '+Y',
          forward: '+Z',
          bindPose: tpl.bindPose,
          helpers: b.helpers,
          params: input.params,
          rootBone: b.skeleton.bones.find((x) => x.parent === null)?.name ?? null,
          heightM: r4(sizeM[1]),
          sizeM: sizeM.map(r4),
          massKg: Math.round(massKg * 100) / 100,
          volumeM3: Math.round(volumeM3 * 1e6) / 1e6,
          centerOfMass: centerOfMass.map(r4),
          boneMassKg,
          floats: !!tpl.floats,
          motion: {
            clips: clipDefs.map((c) => ({ name: c.name, mode: c.mode, period: c.period, fps })),
            plants: input.plants.map((s) => ({ name: s.name, parent: s.parent, bones: plantBoneNames(s), motion: s.motion })),
            helpers: b.skeleton.bones.filter((x) => x.drive).map((x) => ({ bone: x.name, source: x.drive!.source, factor: x.drive!.factor })),
          },
          groundContacts: groundContactsOf(b, sizeM[1]),
        },
      },
    });
    variants.push({ helpers: b.helpers, fileName: `${baseName}${humanoid && !b.helpers ? '_noHelpers' : ''}.glb`, glb, bones: names.length, skin });
    tick(b.helpers ? 'variantHelpers' : humanoid ? 'variantNoHelpers' : 'variant');
  }
  return { template: input.template, style, mesh, colors, rawTriangles, cell, components: countComponents(solid), volumeM3, massKg, centerOfMass, sizeM, timings, variants };
}
