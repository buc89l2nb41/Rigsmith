// 사람형 틀. 비율 매개변수 → 뼈대(T포즈) + 기본 부품 배치.
// 본 이름은 엔진 휴머노이드 매핑이 이름으로 자동 인식하는 규칙(HumanBodyBones 이름)을 따릅니다.
// 좌표: +Y 위, +Z 앞. 캐릭터의 왼쪽(Left)이 +X입니다.
import { type Vec3, v3 } from './math.ts';
import { type Part, prepareParts, sceneDistance } from './parts.ts';
import { type PlantSpec, plantBones } from './planted.ts';
import { type Bone, type PartSpec, type Skeleton, boneLength, makeBone, placeParts } from './skeleton.ts';

/**
 * 사람형 매개변수. 길이·굵기는 모두 미터입니다(화면에는 cm로 보입니다).
 * 키는 따로 두지 않고 다리 + 상체 + 목 + 머리 높이의 합으로 정해집니다(humanoidHeight).
 * 굵기는 키와 상관없이 그대로라서, 길이만 바꾸면 몸이 "길어지고", 확대되지 않습니다.
 */
export interface HumanoidParams {
  /** 다리 길이: 엉덩이 관절 ~ 바닥 */
  legLength: number;
  /** 상체 길이: 엉덩이 관절 ~ 목 시작 */
  torsoLength: number;
  /** 목 길이 */
  neckLength: number;
  /** 머리 높이 */
  headHeight: number;
  /** 팔 길이: 어깨 관절 ~ 손목 */
  armLength: number;
  /** 어깨 폭: 양 어깨 관절 사이 */
  shoulderWidth: number;
  /** 몸통 두께: 가슴 앞뒤 */
  torsoDepth: number;
  /** 팔다리 굵기: 허벅지 윗부분 지름(나머지 팔다리는 같은 비율로) */
  limbThickness: number;
  /** 가운뎃손가락 길이(나머지 손가락은 같은 비율로) */
  fingerLength: number;
  /** 손가락 굵기: 지름 */
  fingerThickness: number;
  /** 손가락 벌림(도) */
  fingerSpread: number;
}

/** 기준 사람(키 1.75m)의 값. 굵기 배율을 구할 때 기준이 됩니다. */
export const DEFAULT_HUMANOID: HumanoidParams = {
  legLength: 0.84,
  torsoLength: 0.59,
  neckLength: 0.0875,
  headHeight: 0.233,
  armLength: 0.569,
  shoulderWidth: 0.3675,
  torsoDepth: 0.217,
  limbThickness: 0.1575,
  fingerLength: 0.105,
  fingerThickness: 0.01925,
  fingerSpread: 6,
};

/** [최소, 최대, 간격] (미터, 벌림은 도) */
export const HUMANOID_PARAM_RANGES: Record<keyof HumanoidParams, [number, number, number]> = {
  legLength: [0.3, 1.3, 0.005],
  torsoLength: [0.22, 0.9, 0.005],
  neckLength: [0.02, 0.25, 0.0025],
  headHeight: [0.12, 0.45, 0.0025],
  armLength: [0.25, 0.9, 0.005],
  shoulderWidth: [0.22, 0.6, 0.0025],
  torsoDepth: [0.12, 0.4, 0.0025],
  limbThickness: [0.08, 0.3, 0.0025],
  fingerLength: [0.06, 0.16, 0.001],
  fingerThickness: [0.011, 0.03, 0.0005],
  fingerSpread: [0, 20, 0.5],
};

/** 키를 이루는 네 부위 */
export const HEIGHT_PARTS = ['legLength', 'torsoLength', 'neckLength', 'headHeight'] as const;

export function humanoidHeight(p: HumanoidParams): number {
  return p.legLength + p.torsoLength + p.neckLength + p.headHeight;
}

/**
 * 키를 h로 맞춥니다. 네 부위가 지금 비율 그대로 늘거나 줄고, 굵기는 그대로입니다.
 * 팔 길이는 키 합계에 들어가지 않지만, 키 큰 사람의 팔이 짧아 보이지 않게 같은 비율로 함께 늘립니다.
 */
export function withHeight(p: HumanoidParams, h: number): HumanoidParams {
  const k = h / humanoidHeight(p);
  const out = { ...p };
  for (const key of [...HEIGHT_PARTS, 'armLength'] as const) {
    const [lo, hi] = HUMANOID_PARAM_RANGES[key];
    out[key] = Math.min(hi, Math.max(lo, p[key] * k));
  }
  return out;
}

/** 굵기 배율(기준 사람 대비)과 기준 길이 단위. 부품 굵기·녹이기 반경은 키가 아니라 이 값들을 따릅니다. */
export function humanoidScales(p: HumanoidParams) {
  const D = DEFAULT_HUMANOID;
  return {
    /** 기준 길이(m): 기준 사람 키. 굵기·반경 상수에 곱합니다. */
    R: 1.75,
    T: p.torsoDepth / D.torsoDepth,
    L: p.limbThickness / D.limbThickness,
    F: p.fingerThickness / D.fingerThickness,
    FL: p.fingerLength / D.fingerLength,
  };
}

export const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'] as const;
const PHALANX = ['Proximal', 'Intermediate', 'Distal'] as const;

/** 엔진이 이름으로 잡는 표준 본 목록(보조 본 제외). 검사기가 씁니다. */
export function standardBoneNames(): string[] {
  const names = ['Hips', 'Spine', 'Chest', 'Neck', 'Head'];
  for (const s of ['Left', 'Right']) {
    names.push(`${s}Shoulder`, `${s}UpperArm`, `${s}LowerArm`, `${s}Hand`, `${s}UpperLeg`, `${s}LowerLeg`, `${s}Foot`, `${s}Toes`);
    for (const f of FINGERS) for (const p of PHALANX) names.push(`${s}${f}${p}`);
  }
  return names;
}

export function buildHumanoidSkeleton(p: HumanoidParams, helpers = true): Skeleton {
  const { R, T, L, F, FL } = humanoidScales(p);
  const bones: Bone[] = [];
  const add = (b: Bone) => { bones.push(b); return b; };

  const headLen = p.headHeight;
  const neckLen = p.neckLength;
  const footH = 0.04 * R;
  const legBones = Math.max(0.05, p.legLength - footH);
  const thigh = legBones * (0.225 / 0.44);
  const shin = legBones - thigh;
  const hipY = footH + shin + thigh;
  const torsoLen = p.torsoLength;
  const hipsLen = 0.3 * torsoLen;
  const spineLen = 0.3 * torsoLen;
  const chestLen = 0.4 * torsoLen;

  add(makeBone('Root', null, [0, 0, 0], [0, 0.1 * R, 0], true));
  const hips = add(makeBone('Hips', 'Root', [0, hipY, 0], [0, hipY + hipsLen, 0]));
  const spine = add(makeBone('Spine', 'Hips', hips.tail, v3.add(hips.tail, [0, spineLen, 0])));
  const chest = add(makeBone('Chest', 'Spine', spine.tail, v3.add(spine.tail, [0, chestLen, 0])));
  const neck = add(makeBone('Neck', 'Chest', chest.tail, v3.add(chest.tail, [0, neckLen, 0])));
  add(makeBone('Head', 'Neck', neck.tail, v3.add(neck.tail, [0, headLen, 0])));

  for (const side of ['Left', 'Right'] as const) {
    const sx = side === 'Left' ? 1 : -1;
    const shoulderY = chest.tail[1] - 0.025 * R;
    const shoulderHalf = Math.max(0.045 * R, p.shoulderWidth / 2);
    const clavStart: Vec3 = [sx * 0.03 * R, shoulderY, 0];
    const clavEnd: Vec3 = [sx * shoulderHalf, shoulderY, 0];
    add(makeBone(`${side}Shoulder`, 'Chest', clavStart, clavEnd));
    const upperArm = p.armLength * (0.17 / 0.325);
    const lowerArm = p.armLength * (0.155 / 0.325);
    const handLen = 0.055 * R * FL ** 0.3;
    const elbow: Vec3 = [clavEnd[0] + sx * upperArm, shoulderY, 0];
    const wrist: Vec3 = [elbow[0] + sx * lowerArm, shoulderY, 0];
    const knuckle: Vec3 = [wrist[0] + sx * handLen, shoulderY, 0];
    add(makeBone(`${side}UpperArm`, `${side}Shoulder`, clavEnd, elbow));
    add(makeBone(`${side}LowerArm`, `${side}UpperArm`, elbow, wrist));
    add(makeBone(`${side}Hand`, `${side}LowerArm`, wrist, knuckle));

    // 손가락: T포즈에서 손바닥은 아래(-Y), 엄지는 앞(+Z)입니다.
    const spread = (p.fingerSpread * Math.PI) / 180;
    const fl = FL * R;
    const lens: Record<(typeof FINGERS)[number], [number, number, number]> = {
      Thumb: [0.022, 0.018, 0.016],
      Index: [0.026, 0.016, 0.013],
      Middle: [0.028, 0.018, 0.014],
      Ring: [0.026, 0.017, 0.013],
      Little: [0.021, 0.013, 0.012],
    };
    // 손가락 사이 간격(Z). 손가락 반지름 0.0055R × 굵기 배율과 맞춰, 굵기 1 이상에서 틈이 0.003R × 굵기가 되게 둡니다.
    const lateral = 0.014 * R * Math.max(1, F);
    FINGERS.forEach((f, fi) => {
      let base: Vec3;
      let dir: Vec3;
      if (f === 'Thumb') {
        // 엄지: 손바닥 앞쪽 아래에서 나와 바깥으로 뻗습니다. 첫 마디는 앞으로 약 20°, 둘째·끝 마디는 거의 바깥쪽.
        // (처음에는 앞으로 약 47° 향하게 뒀는데, 다른 사람형 리그의 자세를 옮겨 붙이면 엄지만 31~53° 어긋났습니다.)
        base = [wrist[0] + sx * 0.012 * R, shoulderY - 0.012 * R * F, 0.024 * R * Math.max(0.8, F)];
        const d1 = v3.norm([sx * 0.94, -0.12, 0.33]);
        const d2 = v3.norm([sx * 0.99, -0.03, 0.12]);
        let parentT = `${side}Hand`;
        let headT = base;
        PHALANX.forEach((ph, pi) => {
          const tail = v3.add(headT, v3.scale(pi === 0 ? d1 : d2, lens[f][pi] * fl));
          const name = `${side}${f}${ph}`;
          add(makeBone(name, parentT, headT, tail));
          parentT = name;
          headT = tail;
        });
        return;
      } else {
        const lane = 1.5 - (fi - 1); // Index 1.5 … Little -1.5
        base = [knuckle[0] - sx * (fi === 4 ? 0.006 * R : 0), shoulderY, lane * lateral];
        const yaw = lane * spread * 0.5;
        dir = v3.norm([sx * Math.cos(yaw), 0, Math.sin(yaw)]);
      }
      let parent = `${side}Hand`;
      let head = base;
      PHALANX.forEach((ph, pi) => {
        const tail = v3.add(head, v3.scale(dir, lens[f][pi] * fl));
        const name = `${side}${f}${ph}`;
        add(makeBone(name, parent, head, tail));
        parent = name;
        head = tail;
      });
    });

    const hipX = sx * 0.055 * R * Math.max(0.85, T ** 0.5) * Math.max(1, L ** 0.7);
    const hipJoint: Vec3 = [hipX, hipY, 0];
    const knee: Vec3 = [hipX, hipY - thigh, 0];
    const ankle: Vec3 = [hipX, footH, -0.005 * R];
    const ball: Vec3 = [hipX, 0.012 * R, 0.085 * R];
    const toeTip: Vec3 = [hipX, 0.01 * R, 0.125 * R];
    add(makeBone(`${side}UpperLeg`, 'Hips', hipJoint, knee));
    add(makeBone(`${side}LowerLeg`, `${side}UpperLeg`, knee, ankle));
    add(makeBone(`${side}Foot`, `${side}LowerLeg`, ankle, ball));
    add(makeBone(`${side}Toes`, `${side}Foot`, ball, toeTip));

    // IK 타깃 본: 루트 아래에 두어 손발 끝 위치를 잡습니다. 부품은 붙지 않습니다.
    add(makeBone(`${side}HandIK`, 'Root', knuckle, v3.add(knuckle, [0, 0.05 * R, 0]), true));
    add(makeBone(`${side}FootIK`, 'Root', ankle, v3.add(ankle, [0, 0.05 * R, 0]), true));
  }
  if (helpers) addJointHelpers(bones);
  return { bones };
}

/** 관절 보조 본: [부모 본, 자식 본, 보조 본 이름 끝] */
export const JOINT_HELPERS: [string, string, string][] = [
  ['Shoulder', 'UpperArm', 'ShoulderHelper'],
  ['UpperArm', 'LowerArm', 'ElbowHelper'],
  ['Hips', 'UpperLeg', 'HipHelper'],
  ['UpperLeg', 'LowerLeg', 'KneeHelper'],
];

/**
 * 관절마다 보조 본을 하나씩 더합니다. 부모 본의 자식이고, 자식 본과 같은 자리·같은 방향에서 시작합니다.
 * 자세에서는 자식 본 로컬 회전의 절반만 돕니다(FK가 처리). 이름은 표준 본 이름과 겹치지 않습니다.
 */
function addJointHelpers(bones: Bone[]) {
  const byName = new Map(bones.map((b) => [b.name, b]));
  for (const side of ['Left', 'Right']) {
    for (const [par, child, suffix] of JOINT_HELPERS) {
      const parentName = par === 'Hips' ? 'Hips' : `${side}${par}`;
      const c = byName.get(`${side}${child}`)!;
      const dir = v3.sub(c.tail, c.head);
      const hb = makeBone(`${side}${suffix}`, parentName, c.head, v3.add(c.head, v3.scale(dir, 0.3)), true);
      hb.drive = { source: c.name, factor: 0.5 };
      bones.push(hb);
    }
  }
}

/** 몸 색(선형 RGB). 설계 JSON의 palette가 덮어씁니다. */
export interface BodyColors { skin: Vec3; shirt: Vec3; pants: Vec3; shoes: Vec3 }
export const DEFAULT_COLORS: BodyColors = { skin: [0.83, 0.56, 0.44], shirt: [0.36, 0.5, 0.72], pants: [0.3, 0.32, 0.4], shoes: [0.55, 0.36, 0.26] };

/** 뼈대에 맞춰 기본 부품을 자동으로 배치합니다. 크기는 키와 굵기 배율에 비례합니다. */
export function defaultHumanoidParts(sk: Skeleton, p: HumanoidParams, colors: BodyColors = DEFAULT_COLORS): PartSpec[] {
  const { skin: SKIN, shirt: SHIRT, pants: PANTS, shoes: SHOE } = colors;
  // 굵기·녹이기 반경은 키가 아니라 기준 길이 R과 굵기 배율을 따릅니다.
  const { R, T, L, F } = humanoidScales(p);
  const byName = new Map(sk.bones.map((b) => [b.name, b]));
  const len = (n: string) => boneLength(byName.get(n)!);
  const specs: PartSpec[] = [];
  const add = (s: Omit<PartSpec, 'id'>) => specs.push({ id: `${s.bone}_${specs.filter((x) => x.bone === s.bone).length}`, ...s });

  // 몸통 (본 로컬 +Y가 위)
  // 엉덩이·허리 도형 높이는 뼈 길이를 따릅니다. 고정 높이로 두면 상체가 길어질 때 엉덩이와 허리 사이가 끊깁니다.
  add({ bone: 'Hips', shape: 'ellipsoid', offset: [0, len('Hips') * 0.35, 0], size: [0.078 * R * T, Math.max(0.06 * R, 0.7 * len('Hips')), 0.06 * R * T], color: PANTS, k: 0.01 * R, weightBand: 0.045 * R });
  add({ bone: 'Spine', shape: 'ellipsoid', offset: [0, len('Spine') * 0.55, 0], size: [0.08 * R * T, 0.55 * len('Spine'), 0.058 * R * T], color: SHIRT, k: 0.03 * R, weightBand: 0.01 * R });
  add({ bone: 'Chest', shape: 'roundBox', offset: [0, len('Chest') * 0.45, 0.004 * R], size: [0.1 * R * T, len('Chest') * 0.55, 0.062 * R * T, 0.05 * R * Math.min(1, T)], color: SHIRT, k: 0.03 * R });
  add({ bone: 'Neck', shape: 'capsule', offset: [0, -0.01 * R, 0], size: [len('Neck') + 0.01 * R, 0.03 * R * Math.sqrt(T)], color: SKIN, k: 0.018 * R, weightBand: 0.006 * R });
  const hl = len('Head');
  add({ bone: 'Head', shape: 'ellipsoid', offset: [0, hl * 0.52, 0.006 * R], size: [hl * 0.43, hl * 0.54, hl * 0.48], color: SKIN, k: 0.014 * R });

  for (const s of ['Left', 'Right']) {
    // 어깨 부품은 목에서 떨어뜨려 둡니다(목과 어깨는 같은 줄기가 아니라 웨이트가 섞이면 안 됩니다).
    // 목과 어깨 사이는 가슴 부품이 채웁니다.
    const clavStartOffset = 0.042 * R * Math.sqrt(T);
    add({ bone: `${s}Shoulder`, shape: 'capsule', offset: [0, clavStartOffset, 0], size: [Math.max(0.005 * R, len(`${s}Shoulder`) - clavStartOffset), 0.032 * R * Math.sqrt(T)], color: SHIRT, k: 0.03 * R, weightBand: 0.008 * R });
    // 위팔 웨이트 띠는 위팔과 목 사이 틈의 80%를 넘지 않게 합니다(넘으면 위팔 웨이트가 목으로 샙니다).
    const ua0 = 0.035 * R * L;
    const neckR = 0.03 * R * Math.sqrt(T);
    const armGap = Math.abs(byName.get(`${s}UpperArm`)!.head[0]) - ua0 - neckR;
    const uaBand = Math.max(0.005, Math.min(0.022 * R * L, 0.8 * armGap));
    add({ bone: `${s}UpperArm`, shape: 'roundCone', offset: [0, 0, 0], size: [len(`${s}UpperArm`), ua0, 0.027 * R * L], color: SHIRT, k: 0.018 * R, weightBand: uaBand });
    add({ bone: `${s}LowerArm`, shape: 'roundCone', offset: [0, 0, 0], size: [len(`${s}LowerArm`), 0.027 * R * L, 0.0175 * R * L], color: SKIN, k: 0.01 * R, weightBand: 0.016 * R * L });
    // 손바닥: 본 로컬 X = 손등·손바닥 방향(얇게), Z = 손 폭
    const hand = len(`${s}Hand`);
    add({ bone: `${s}Hand`, shape: 'roundBox', offset: [0, hand * 0.5, 0], size: [0.0085 * R * F, hand * 0.55, 0.026 * R * Math.max(1, F), 0.008 * R * F], color: SKIN, k: 0.01 * R, weightBand: 0.012 * R });
    for (const f of FINGERS) {
      for (const ph of PHALANX) {
        const bone = `${s}${f}${ph}`;
        const r = (f === 'Thumb' ? 0.0068 : f === 'Little' ? 0.0048 : 0.0055) * R * F * (ph === 'Distal' ? 0.92 : 1);
        add({ bone, shape: 'capsule', offset: [0, 0, 0], size: [len(bone), r], color: SKIN, k: ph === 'Proximal' ? 0.004 * R : 0.0015 * R, weightBand: 0.001 * R });
      }
    }
    add({ bone: `${s}UpperLeg`, shape: 'roundCone', offset: [0, 0, 0], size: [len(`${s}UpperLeg`), 0.045 * R * L, 0.037 * R * L], color: PANTS, k: 0.02 * R, weightBand: 0.01 * R * L });
    add({ bone: `${s}LowerLeg`, shape: 'roundCone', offset: [0, 0, 0], size: [len(`${s}LowerLeg`), 0.04 * R * L, 0.03 * R * L], color: PANTS, k: 0.012 * R, weightBand: 0.02 * R * L });
    // 발: 본 방향이 앞쪽 아래로 기울어 있어 상자를 본 축에 맞춥니다.
    const foot = len(`${s}Foot`);
    add({ bone: `${s}Foot`, shape: 'roundBox', offset: [0, foot * 0.45, 0], size: [0.028 * R * L, foot * 0.6, 0.022 * R, 0.018 * R], color: SHOE, k: 0.012 * R });
    add({ bone: `${s}Toes`, shape: 'roundBox', offset: [0, len(`${s}Toes`) * 0.45, 0], size: [0.027 * R * L, len(`${s}Toes`) * 0.6, 0.016 * R, 0.014 * R], color: SHOE, k: 0.008 * R });
  }
  return specs;
}

export interface HumanoidBuild {
  skeleton: Skeleton;
  specs: PartSpec[];
  parts: Part[];
  /** 심은 본 사양 중 반려된 것의 이유 */
  plantErrors: string[];
  /** 틀 본 수(심은 본은 이 뒤에 붙습니다) */
  templateBoneCount: number;
  /** 관절 보조 본을 넣었는지 */
  helpers: boolean;
}

export function buildHumanoid(p: HumanoidParams, planted: PlantSpec[] = [], helpers = true, colors: BodyColors = DEFAULT_COLORS): HumanoidBuild {
  const skeleton = buildHumanoidSkeleton(p, helpers);
  const templateBoneCount = skeleton.bones.length;
  const specs = defaultHumanoidParts(skeleton, p, colors);
  // 사슬을 하나씩 심습니다. 앞서 쌓인 몸(틀 + 먼저 심은 사슬)의 표면에 뿌리를 붙입니다.
  const plantErrors: string[] = [];
  for (const spec of planted) {
    const pps = prepareParts(placeParts(skeleton, specs));
    const pr = plantBones(skeleton, [spec], (q) => sceneDistance(pps, q));
    skeleton.bones.push(...pr.bones);
    specs.push(...pr.parts);
    plantErrors.push(...pr.errors);
  }
  return { skeleton, specs, parts: placeParts(skeleton, specs), plantErrors, templateBoneCount, helpers };
}

/**
 * 사람형 규칙 검사의 일부: 심은 본이 틀 본(표준 본·보조 본)의 이름·부모·위치를 바꾸지 않았는지,
 * 심은 본이 모두 틀 본 아래에 매달려 있는지 확인합니다.
 */
export function checkTemplateIntact(b: HumanoidBuild, p: HumanoidParams): string[] {
  const reasons: string[] = [];
  const fresh = buildHumanoidSkeleton(p, b.helpers).bones;
  const byName = new Map(b.skeleton.bones.map((x) => [x.name, x]));
  for (const f of fresh) {
    const x = byName.get(f.name);
    if (!x) { reasons.push(`틀 본 ${f.name}이 없습니다.`); continue; }
    if (x.parent !== f.parent) reasons.push(`틀 본 ${f.name}의 부모가 ${f.parent}에서 ${x.parent}로 바뀌었습니다.`);
    if (v3.len(v3.sub(x.head, f.head)) > 1e-9 || v3.len(v3.sub(x.tail, f.tail)) > 1e-9) reasons.push(`틀 본 ${f.name}의 위치가 바뀌었습니다.`);
  }
  const templateNames = new Set(fresh.map((f) => f.name));
  for (const x of b.skeleton.bones) {
    if (templateNames.has(x.name)) continue;
    let cur: string | null = x.parent;
    const seen = new Set<string>();
    while (cur !== null && !templateNames.has(cur)) {
      if (seen.has(cur)) { reasons.push(`심은 본 ${x.name}의 부모 줄이 고리를 이룹니다.`); break; }
      seen.add(cur);
      cur = byName.get(cur)?.parent ?? null;
    }
    if (cur === null) reasons.push(`심은 본 ${x.name}이 틀 본 아래에 매달려 있지 않습니다.`);
  }
  return [...b.plantErrors, ...reasons];
}

