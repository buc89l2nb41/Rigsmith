// 다리 틀: 거미·게(옆으로 벌린 다리), 네발 짐승(몸 아래로 선 다리).
// 본: Body(루트, 몸통 앞뒤 +Z) → Head(앞), Abdomen(뒤), Leg{L|R}{i}_{k}(i = 1..쌍 수, k = 1..마디 수, 앞에서 뒤로)
// 움직임: 다리마다 디딤 점을 두고 IK로 무릎을 풉니다(제자리 걸음, 러닝머신처럼 디딘 발이 뒤로 밀림).
//   벌린 다리: 이웃 다리끼리 반 박자씩 엇갈리는 걸음(거미·곤충). 선 다리: 왼뒤 → 왼앞 → 오른뒤 → 오른앞 순서(네발 걷기).
import { type Animator, type Colors, type ParamDef, type Params, PlantLayer, type TemplateDef, aimChain, parentIndices, skinQOf } from '../creature.ts';
import { type Vec3, mix, quatAxisAngle, quatConj, quatFromYTo, quatRotate, v3 } from '../math.ts';
import { solveTwoBoneKnee } from '../motion.ts';
import { type GaitDrive, during } from '../customMotion.ts';
import type { PlantSpec } from '../planted.ts';
import { type Pose, emptyPose } from '../pose.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from '../skeleton.ts';

const TAU = Math.PI * 2;
const SIDES = [['L', 1], ['R', -1]] as const;
const legName = (side: string, i: number, k: number) => `Leg${side}${i + 1}_${k + 1}`;

interface LegLayout { side: string; sx: number; i: number; hip: Vec3; foot: Vec3; lens: number[]; pole: Vec3; r: number; tilt: number; teeth: number; toothScale: number; /** 직접 자리: 발 → 발목 방향(왼쪽 기준을 좌우에 맞춰 뒤집은 것) */ ankleDir?: Vec3; /** 같은 방향의 적은 값 그대로(왼쪽 기준, 움직임에서 섞을 때 씀) */ ankleRaw?: Vec3 }

/** 쌍별 세부 값(pair{i}Length 등). 기본값이면 앞·뒤 배율만 씁니다. */
const MAX_PAIRS = 5;
const pv = (p: Params, i: number, k: string, def: number) => p[`pair${i + 1}${k}`] ?? def;

/** 직접 자리(legRig = 1): 본 끝과 다리 관절 자리를 숫자로 적습니다. 왼쪽(+X) 기준이고 오른쪽은 X를 뒤집습니다. */
const isRig = (p: Params) => (p.legRig ?? 0) >= 0.5;

function rigLayout(p: Params) {
  const pairs = Math.round(p.legPairs);
  const legs: LegLayout[] = [];
  const poleOut = p.legPoleOut ?? 0.5;
  // 직접 자리에서도 legStyle = 1이면 선 다리(네발 걷기 순서, 무릎이 앞뒤로 굽음)입니다. 생성 메시 가져오기가 씁니다.
  const upright = (p.legStyle ?? 0) >= 0.5;
  for (const [side, sx] of SIDES) for (let i = 0; i < pairs; i++) {
    const u = pairs === 1 ? 0 : i / (pairs - 1);
    const mirror = (q: Vec3): Vec3 => [q[0] * sx, q[1], q[2]];
    const lens = [1, 2, 3].map((k) => pv(p, i, `Len${k}`, 0.05)).slice(0, Math.round(p.legSegments));
    const teeth = Math.round(pv(p, i, 'Teeth', 0)) || (i === 0 ? Math.round(p.frontTeeth ?? 0) : 0);
    legs.push({
      side, sx, i, lens, teeth, toothScale: pv(p, i, 'ToothSize', 1),
      hip: mirror([pv(p, i, 'HipX', 0.05), pv(p, i, 'HipY', 0.06), pv(p, i, 'HipZ', 0)]),
      foot: mirror([pv(p, i, 'FootAtX', 0.12), 0, pv(p, i, 'FootAtZ', 0)]),
      ankleDir: v3.norm(mirror([pv(p, i, 'AnkleX', 0), pv(p, i, 'AnkleY', 1), pv(p, i, 'AnkleZ', 0)])),
      ankleRaw: [pv(p, i, 'AnkleX', 0), pv(p, i, 'AnkleY', 1), pv(p, i, 'AnkleZ', 0)],
      pole: upright ? [0, 0, u < 0.5 ? -1 : 1] : v3.norm(mirror([poleOut, 1, 0])),
      r: p.legRadius * (i === 0 ? p.frontLegThick ?? 1 : 1) * pv(p, i, 'Thick', 1),
      tilt: 0,
    });
  }
  const y = p.rigBodyY ?? 0.08;
  return {
    pairs, segs: Math.round(p.legSegments), upright, bl: Math.abs((p.rigBodyZ1 ?? 0.1) - (p.rigBodyZ0 ?? -0.1)), br: p.bodyRadius, y, legs, legR: p.legRadius, teeth: Math.round(p.frontTeeth ?? 0),
    body: [[0, y, p.rigBodyZ0 ?? -0.1], [0, y, p.rigBodyZ1 ?? 0.1]] as [Vec3, Vec3],
    head: [[0, p.rigHeadY0 ?? y, p.rigHeadZ0 ?? 0.1], [0, p.rigHeadY1 ?? y, p.rigHeadZ1 ?? 0.16]] as [Vec3, Vec3],
  };
}

function layout(p: Params) {
  if (isRig(p)) return rigLayout(p);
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
    // 앞다리가 굵으면 그만큼 첫 쌍을 뒤로 물려 머리와 띄웁니다(기본 굵기면 그대로).
    const zFront = bl * 0.38 - Math.max(0, (p.frontLegThick ?? 1) * pv(p, 0, 'Thick', 1) - 1) * p.legRadius * 1.2;
    const z = mix(zFront, -bl * 0.38, u);
    // 쌍별 값: 길이는 앞(frontLegScale)에서 뒤(backLegScale)로 고르게 바뀌고, 굵기 배율은 첫 쌍에만 씁니다.
    const scale = mix(p.frontLegScale ?? 1, p.backLegScale ?? 1, u) * pv(p, i, 'Length', 1);
    const hip: Vec3 = upright ? [sx * br * 0.55, y - br * 0.25, z] : [sx * br * 0.85, y - br * 0.1, z];
    // 발: 벌린 다리는 옆으로 멀리(앞다리는 앞으로, 뒷다리는 뒤로 부채꼴), 선 다리는 몸 아래
    const fan = (0.5 - u) * 0.9 * (p.legSweep ?? 1);
    const reach = ll * scale * (p.footReach ?? 0.62) * pv(p, i, 'FootOut', 1);
    const footZ = pv(p, i, 'FootZ', 0);
    const foot: Vec3 = upright
      ? [sx * br * 0.6 * pv(p, i, 'FootOut', 1), 0, z + (0.5 - u) * bl * 0.1 + footZ]
      : [hip[0] + sx * reach * Math.cos(fan), 0, z + reach * Math.sin(fan) + footZ];
    // 무릎 굽는 쪽: 벌린 다리는 위·바깥, 선 다리 앞다리는 뒤(-Z), 뒷다리는 앞(+Z)
    const pole: Vec3 = upright ? [0, 0, u < 0.5 ? -1 : 1] : v3.norm([sx * (p.legPoleOut ?? 0.5), 1, 0]);
    const teeth = Math.round(pv(p, i, 'Teeth', 0)) || (i === 0 ? Math.round(p.frontTeeth ?? 0) : 0);
    legs.push({
      side, sx, i, hip, foot, lens: ratios.map((r) => r * ll * scale), pole,
      r: p.legRadius * (i === 0 ? p.frontLegThick ?? 1 : 1) * pv(p, i, 'Thick', 1),
      tilt: (p.footTilt ?? 0.35) + pv(p, i, 'Tilt', 0), teeth, toothScale: pv(p, i, 'ToothSize', 1),
    });
  }
  return { pairs, segs, upright, bl, br, y, legs, legR: p.legRadius, teeth: Math.round(p.frontTeeth ?? 0), body: undefined as [Vec3, Vec3] | undefined, head: undefined as [Vec3, Vec3] | undefined };
}

/** 다리 하나의 관절 점(엉덩이 → … → 발). 3마디면 끝 마디(발목 → 발)는 발 위쪽에 거의 곧게 섭니다. */
function legPoints(L: LegLayout, foot: Vec3, upright: boolean): Vec3[] {
  const n = L.lens.length;
  let ankle = foot;
  if (n === 3) {
    const out: Vec3 = L.ankleDir ?? (upright ? [0, 1, 0] : v3.norm([L.sx * L.tilt, 1, 0]));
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
    { key: 'frontLegScale', label: '앞다리 길이 배율', unit: 'ratio', min: 0.5, max: 2, step: 0.05, default: 1, note: '첫 쌍의 길이 배율. 가운데 쌍은 backLegScale까지 고르게 바뀝니다' },
    { key: 'backLegScale', label: '뒷다리 길이 배율', unit: 'ratio', min: 0.5, max: 2, step: 0.05, default: 1, note: '마지막 쌍의 길이 배율' },
    { key: 'frontLegThick', label: '앞다리 굵기 배율', unit: 'ratio', min: 0.5, max: 3, step: 0.05, default: 1, note: '첫 쌍만 굵게(땅 파는 앞다리, 집게발)' },
    { key: 'legSweep', label: '발 부채꼴 정도', unit: 'ratio', min: 0, max: 2, step: 0.05, default: 1, note: '벌린 다리에서 앞발은 앞으로, 뒷발은 뒤로 벌어지는 정도. 0이면 모두 옆으로' },
    { key: 'footReach', label: '발 옆 거리 (다리 길이 배율)', unit: 'ratio', min: 0.3, max: 0.9, step: 0.01, default: 0.62, note: '벌린 다리에서 엉덩이부터 발까지 옆 거리' },
    { key: 'footTilt', label: '끝 마디 바깥 기울기', unit: 'ratio', min: 0, max: 2, step: 0.05, default: 0.35, note: '벌린 다리 3마디일 때 끝 마디가 바깥으로 눕는 정도. 0이면 곧게 섬' },
    { key: 'frontTeeth', label: '앞다리 이빨 수', unit: 'count', min: 0, max: 5, step: 1, default: 0, note: '첫 쌍 가운데 마디 바깥쪽에 난 가시(땅 파는 다리)' },
    { key: 'legPoleOut', label: '무릎 바깥 기울기', unit: 'ratio', min: 0, max: 3, step: 0.05, default: 0.5, detail: true, note: '벌린 다리 무릎이 굽는 쪽(위 1에 대한 바깥 몫)' },
    // 직접 자리: 1이면 몸통·머리 본 끝과 다리 관절을 아래 숫자로 정합니다(몸통 길이·다리 길이 같은 비율 값 대신).
    { key: 'legRig', label: '직접 자리 (0=비율, 1=숫자로)', unit: 'flag', min: 0, max: 1, step: 1, default: 0, detail: true, note: '1이면 rig·pair{N}Hip·FootAt·Len·Ankle 값으로 본 자리를 정합니다' },
    { key: 'rigBodyY', label: '몸통 본 높이', unit: 'm', min: 0.005, max: 2, step: 0.001, default: 0.08, detail: true },
    { key: 'rigBodyZ0', label: '몸통 본 뒤 끝 z', unit: 'm', min: -2, max: 2, step: 0.001, default: -0.1, detail: true },
    { key: 'rigBodyZ1', label: '몸통 본 앞 끝 z', unit: 'm', min: -2, max: 2, step: 0.001, default: 0.1, detail: true },
    { key: 'rigHeadY0', label: '머리 본 뿌리 높이', unit: 'm', min: 0, max: 2, step: 0.001, default: 0.08, detail: true },
    { key: 'rigHeadZ0', label: '머리 본 뿌리 z', unit: 'm', min: -2, max: 2, step: 0.001, default: 0.1, detail: true },
    { key: 'rigHeadY1', label: '머리 본 끝 높이', unit: 'm', min: 0, max: 2, step: 0.001, default: 0.08, detail: true },
    { key: 'rigHeadZ1', label: '머리 본 끝 z', unit: 'm', min: -2, max: 2, step: 0.001, default: 0.16, detail: true },
    // 쌍별 세부 값(1 = 맨 앞 쌍). 위의 앞·뒤 값에 곱하거나 더합니다.
    ...Array.from({ length: MAX_PAIRS }, (_, i): ParamDef[] => [
      { key: `pair${i + 1}Length`, label: `${i + 1}쌍 길이 배율`, unit: 'ratio', min: 0.3, max: 2, step: 0.05, default: 1, detail: true },
      { key: `pair${i + 1}Thick`, label: `${i + 1}쌍 굵기 배율`, unit: 'ratio', min: 0.4, max: 3, step: 0.05, default: 1, detail: true },
      { key: `pair${i + 1}FootZ`, label: `${i + 1}쌍 발 앞뒤 옮김`, unit: 'm', min: -0.5, max: 0.5, step: 0.005, default: 0, detail: true },
      { key: `pair${i + 1}FootOut`, label: `${i + 1}쌍 발 옆 거리 배율`, unit: 'ratio', min: 0.4, max: 1.8, step: 0.05, default: 1, detail: true },
      { key: `pair${i + 1}Tilt`, label: `${i + 1}쌍 끝 마디 기울기 더함`, unit: 'ratio', min: -1, max: 1.5, step: 0.05, default: 0, detail: true },
      { key: `pair${i + 1}Teeth`, label: `${i + 1}쌍 이빨 수`, unit: 'count', min: 0, max: 5, step: 1, default: 0, detail: true },
      { key: `pair${i + 1}ToothSize`, label: `${i + 1}쌍 이빨 크기 배율`, unit: 'ratio', min: 0.3, max: 3, step: 0.05, default: 1, detail: true },
      // 직접 자리(legRig = 1)에서만 씁니다. 왼쪽 다리 기준(m).
      { key: `pair${i + 1}HipX`, label: `${i + 1}쌍 엉덩이 x`, unit: 'm', min: 0, max: 2, step: 0.001, default: 0.05, detail: true },
      { key: `pair${i + 1}HipY`, label: `${i + 1}쌍 엉덩이 높이`, unit: 'm', min: 0, max: 2, step: 0.001, default: 0.06, detail: true },
      { key: `pair${i + 1}HipZ`, label: `${i + 1}쌍 엉덩이 z`, unit: 'm', min: -2, max: 2, step: 0.001, default: 0, detail: true },
      { key: `pair${i + 1}FootAtX`, label: `${i + 1}쌍 발 x`, unit: 'm', min: 0, max: 3, step: 0.001, default: 0.12, detail: true },
      { key: `pair${i + 1}FootAtZ`, label: `${i + 1}쌍 발 z`, unit: 'm', min: -3, max: 3, step: 0.001, default: 0, detail: true },
      { key: `pair${i + 1}Len1`, label: `${i + 1}쌍 첫 마디 길이`, unit: 'm', min: 0.003, max: 2, step: 0.001, default: 0.05, detail: true },
      { key: `pair${i + 1}Len2`, label: `${i + 1}쌍 둘째 마디 길이`, unit: 'm', min: 0.003, max: 2, step: 0.001, default: 0.05, detail: true },
      { key: `pair${i + 1}Len3`, label: `${i + 1}쌍 끝 마디 길이`, unit: 'm', min: 0.003, max: 2, step: 0.001, default: 0.05, detail: true },
      { key: `pair${i + 1}AnkleX`, label: `${i + 1}쌍 발목 방향 x`, unit: 'ratio', min: -1, max: 1, step: 0.01, default: 0, detail: true },
      { key: `pair${i + 1}AnkleY`, label: `${i + 1}쌍 발목 방향 y`, unit: 'ratio', min: -1, max: 1, step: 0.01, default: 1, detail: true },
      { key: `pair${i + 1}AnkleZ`, label: `${i + 1}쌍 발목 방향 z`, unit: 'ratio', min: -1, max: 1, step: 0.01, default: 0, detail: true },
    ]).flat(),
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
      const ankle = n === 3 ? v3.add(g.foot, v3.scale(g.ankleDir ?? [0, 1, 0], g.lens[2])) : g.foot;
      if (v3.len(v3.sub(ankle, g.hip)) > (g.lens[0] + g.lens[1]) * 0.995) { r.push('다리가 몸 높이에 비해 짧아 발이 땅에 닿지 않습니다. rideHeight를 줄이거나 legLength를 늘리세요.'); break; }
    }
    if (isRig(p)) { /* 직접 자리: 다리 굵기는 부품으로 따로 줄 수 있어 간격 검사는 웨이트·조각 검사에 맡깁니다. */ }
    else if (p.legRadius * 2.2 > p.bodyLength / Math.max(1, Math.round(p.legPairs)) && Math.round(p.legPairs) > 1) r.push('다리가 몸통 길이에 비해 굵어 이웃 다리가 붙습니다. legRadius를 줄이거나 bodyLength를 늘리세요.');
    else for (let i = 0; i + 1 < L.pairs; i++) {
      const a = L.legs[i], b = L.legs[i + 1];
      if (Math.abs(a.hip[2] - b.hip[2]) < (a.r + b.r) * 1.3) { r.push(`${i + 1}쌍과 ${i + 2}쌍 다리가 굵어 서로 붙습니다. frontLegThick·pair${i + 1}Thick·pair${i + 2}Thick이나 legRadius를 줄이거나 bodyLength를 늘리세요.`); break; }
    }
    return r;
  },
  build(p: Params, colors: Colors) {
    const L = layout(p);
    const bones: Bone[] = [L.body ? makeBone('Body', null, L.body[0], L.body[1]) : makeBone('Body', null, [0, L.y, -L.bl / 2], [0, L.y, L.bl / 2])];
    const specs: PartSpec[] = [];
    specs.push({ id: 'Body_0', bone: 'Body', shape: 'ellipsoid', offset: [0, L.bl / 2, 0], size: [L.br, L.bl * 0.5 + L.br * 0.35, L.br * 0.8], color: colors.body, k: L.br * 0.3 });
    if (p.headSize > 0) {
      const hr = L.br * p.headSize;
      bones.push(L.head ? makeBone('Head', 'Body', L.head[0], L.head[1]) : makeBone('Head', 'Body', [0, L.y, L.bl / 2], [0, L.y + hr * 0.2, L.bl / 2 + hr * 1.4]));
      specs.push({ id: 'Head_0', bone: 'Head', shape: 'ellipsoid', offset: [0, hr * 0.7, 0], size: [hr * 0.85, hr * 0.9, hr * 0.75], color: colors.body, k: hr * 0.35, weightBand: hr * 0.12 });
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
        const r0 = g.r * (1 - 0.18 * k);
        const r1 = g.r * (k === g.lens.length - 1 ? 0.55 : 1 - 0.18 * (k + 1));
        specs.push({ id: `${name}_0`, bone: name, shape: 'roundCone', offset: [0, 0, 0], size: [g.lens[k], r0, r1], color: colors.accent, k: k === 0 ? g.r * 1.2 : g.r * 0.45, weightBand: g.r * 0.4 });
        // 앞다리 이빨: 가운데 마디(k = 1) 바깥 아래쪽으로 난 짧은 가시
        if (k === 1 && g.teeth > 0) {
          const bone = bones[bones.length - 1];
          const axis = v3.norm(v3.sub(bone.tail, bone.head));
          const want = v3.norm([g.sx, -0.35, 0.25]);
          const side = v3.norm(v3.sub(want, v3.scale(axis, v3.dot(want, axis)))); // 본에 수직인 바깥 방향
          const local = quatRotate(quatConj(bone.rotation), side);
          const rr = (r0 + r1) / 2;
          for (let t = 0; t < g.teeth; t++) {
            const along = g.lens[k] * (0.3 + 0.6 * (g.teeth === 1 ? 0.5 : t / (g.teeth - 1)));
            const len = rr * (2.2 + 0.8 * t / Math.max(1, g.teeth - 1)) * g.toothScale;
            specs.push({ id: `${name}_tooth${t + 1}`, bone: name, shape: 'roundCone', offset: v3.add([0, along, 0], v3.scale(local, rr * 0.4)), rotation: quatFromYTo(local), size: [len, rr * 0.45, rr * 0.1], color: colors.accent, k: rr * 0.25, weightBand: rr * 0.2 });
          }
        }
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
  readonly ikBones: Set<number>;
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
    this.ikBones = new Set(this.legBones.flat());
  }

  /** 사용자 움직임의 IK 걸음(customMotion.ts GaitDrive): 키를 먼저 걸고, 다리마다 발끝 목표를 구해 IK로 맞춥니다. */
  private gaitPose(t: number, g: GaitDrive): Pose {
    const pose = emptyPose();
    g.pre(pose);
    const L = this.L;
    const bodyQ = skinQOf(this.sk, pose, this.parents, this.body);
    const bodyT = v3.sub(v3.add(this.sk.bones[this.body].head, pose.rootOffset), quatRotate(bodyQ, this.sk.bones[this.body].head));
    const stance = g.gait.stance ?? 0.6;
    L.legs.forEach((leg, li) => {
      const m = (q: Vec3): Vec3 => [q[0] * leg.sx, q[1], q[2]];
      const hip = v3.add(quatRotate(bodyQ, leg.hip), bodyT);
      // 걸음 위상: 디딤 동안 slide가 -0.5 → 0.5, 든 동안 0.5 → -0.5로 돌아오며 lift = sin
      const step = (g.phase + this.phaseOf(leg)) % 1;
      const st = step < stance;
      const s = st ? step / stance : (step - stance) / (1 - stance);
      const slide = st ? s - 0.5 : 0.5 - s;
      const lift = st ? 0 : Math.sin(Math.PI * s);
      const walkFoot = v3.add(v3.add(leg.foot, v3.scale(m(g.gait.slide ?? [0, 0, 0]), slide)), v3.scale(m(g.gait.lift ?? [0, 0, 0]), lift));
      let foot = walkFoot;
      // 발목·무릎 방향은 왼쪽 기준으로 섞은 뒤 좌우에 맞춥니다.
      let ankleL: Vec3 = leg.ankleRaw ?? (leg.ankleDir ? m(leg.ankleDir) : [0, 1, 0]);
      let poleL: Vec3 = m(leg.pole);
      const f = g.feet.find((x) => x.pair === leg.i + 1);
      if (f) {
        const w = f.window ? during(g.phase, f.window[0], f.window[1]) : 1;
        let target = f.at ? m(f.at) : [...leg.foot] as Vec3;
        if (f.at && f.atHipZ) target = [target[0], target[1], hip[2] + f.at[2]];
        target = v3.add(v3.add(target, v3.scale(m(f.slide ?? (f.at ? [0, 0, 0] : g.gait.slide ?? [0, 0, 0])), slide)), v3.scale(m(f.lift ?? (f.at ? [0, 0, 0] : g.gait.lift ?? [0, 0, 0])), lift));
        if (f.stroke) {
          const a = f.stroke.axis === 'x' ? 0 : f.stroke.axis === 'y' ? 1 : 2;
          const sign = f.stroke.antiphase && leg.sx < 0 ? -1 : 1;
          target[a] += sign * f.stroke.amp * Math.sin(2 * Math.PI * (f.stroke.freq * g.phase + (f.stroke.phase ?? 0)));
        }
        foot = v3.add(v3.scale(walkFoot, 1 - w), v3.scale(target, w));
        if (f.ankle) ankleL = v3.add(v3.scale(ankleL, 1 - w), v3.scale(f.ankle, w));
        if (f.pole) poleL = v3.add(v3.scale(poleL, 1 - w), v3.scale(f.pole, w));
      }
      const pts = legPoints({ ...leg, hip, ankleDir: v3.norm(m(ankleL)), pole: v3.norm(m(poleL)) }, foot, L.upright);
      aimChain(this.sk, pose, this.legBones[li], pts, bodyQ);
    });
    this.plants.apply(pose, t);
    return pose;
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

  poseAt(t: number, mode: string, opt?: { gait?: unknown }): Pose {
    if (opt?.gait) return this.gaitPose(t, opt.gait as GaitDrive);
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
