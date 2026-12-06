// 본 직접 심기. 틀이 만든 뼈대에 사용자가 본 사슬을 더합니다(머리카락, 귀, 꼬리, 망토 자락 등).
// 위치·방향은 부모 본의 로컬 좌표로, 길이·굵기는 미터로 적습니다.
// 몸 비율이 바뀌면 뿌리를 부모 표면에 다시 붙입니다(plantBones의 surface).
import { type Vec3, mat3MulVec, mat3TMulVec, quatAxisAngle, quatConj, quatRotate, quatToMat3, v3 } from './math.ts';
import { type Bone, type PartSpec, type Skeleton, makeBone } from './skeleton.ts';

export type MotionRule =
  | { kind: 'none' }
  /** 사슬 물리로 출렁입니다. stiffness 0~1(클수록 덜 휨), damping 0~1, gravity 배율 */
  | { kind: 'sway'; stiffness: number; damping: number; gravity: number }
  /** 본 축을 중심으로 일정하게 돕니다. speed: 초당 바퀴 수 */
  | { kind: 'spin'; speed: number };

export interface PlantSpec {
  /** 사슬 이름. 본 이름은 `${name}_1`, `${name}_2`, … 입니다. */
  name: string;
  /** 부모 본 이름(표준 본이나 앞서 심은 본) */
  parent: string;
  /** 뿌리 위치: 부모 본 머리 기준, 부모 로컬 좌표(m) */
  offset: Vec3;
  /** 방향: 부모 로컬 좌표의 단위 벡터 */
  direction: Vec3;
  /**
   * 심은 자리의 표면 바깥 방향(부모 로컬). 몸 비율이 바뀌면 이 방향으로 표면을 다시 찾아 뿌리를 붙입니다.
   * 생략하면 direction을 씁니다.
   */
  normal?: Vec3;
  /** 사슬 전체 길이(m) */
  length: number;
  /** 마디 수 1~12 */
  segments: number;
  /** 뿌리·끝 반지름(m) */
  radiusRoot: number;
  radiusTip: number;
  /** 아래로 처지는 정도(마디마다 아래로 꺾는 비율, 0이면 곧음) */
  droop: number;
  color: Vec3;
  motion: MotionRule;
  /** 납작한 사슬(날개·지느러미·귀·잎): 뿌리·끝 반폭(m). 있으면 마디가 둥근 상자가 되고, 두께는 radiusRoot·radiusTip입니다. */
  width?: number;
  widthTip?: number;
  /** 납작한 면을 본 축으로 돌리는 각(도). 0이면 수평으로 넓고(날개), 90이면 세로로 넓습니다(지느러미·귀). */
  twist?: number;
}

export const PLANT_LIMITS = { segments: [1, 12], length: [0.02, 1.4], radius: [0.003, 0.14] } as const;

export function plantBoneNames(s: PlantSpec): string[] {
  return Array.from({ length: s.segments }, (_, i) => `${s.name}_${i + 1}`);
}

export interface PlantResult {
  bones: Bone[];
  parts: PartSpec[];
  errors: string[];
}

/**
 * 심은 본 사슬을 뼈대 뒤에 붙입니다. 틀의 본은 바꾸지 않습니다.
 * 잘못된 사양은 건너뛰고 errors에 이유를 남깁니다(검사기가 반려 이유로 씁니다).
 */
/** 뿌리를 표면보다 이만큼(m) 안쪽에 둡니다. 그래야 첫 마디가 몸에 녹아 붙습니다. */
export const PLANT_INSET = 0.007;

/**
 * surface: 지금까지 쌓인 몸의 거리 함수(있으면 뿌리를 표면에 다시 붙입니다).
 * 저장한 자리에서 normal 방향 직선을 따라 표면(거리 0)을 찾고, 그보다 PLANT_INSET만큼 안쪽에 뿌리를 둡니다.
 * 그래서 머리가 커지거나 몸통이 두꺼워져도 뿌리가 파묻히거나 떠 있지 않습니다.
 */
export function plantBones(sk: Skeleton, specs: PlantSpec[], surface?: (p: Vec3) => number): PlantResult {
  const byName = new Map(sk.bones.map((b) => [b.name, b]));
  const bones: Bone[] = [];
  const parts: PartSpec[] = [];
  const errors: string[] = [];
  const names = new Set<string>();
  for (const s of specs) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(s.name)) { errors.push(`심은 본 이름 "${s.name}"은 영문자로 시작하는 영문·숫자여야 합니다.`); continue; }
    if (names.has(s.name)) { errors.push(`심은 본 이름 "${s.name}"이 겹칩니다.`); continue; }
    const segNames = plantBoneNames(s);
    const clash = segNames.find((n) => byName.has(n));
    if (clash) { errors.push(`심은 본 "${clash}"이 이미 있는 본 이름과 겹칩니다.`); continue; }
    const parent = byName.get(s.parent);
    if (!parent) { errors.push(`"${s.name}"의 부모 본 "${s.parent}"이 없습니다. 부모는 앞서 있는 본이어야 합니다.`); continue; }
    const segs = Math.round(s.segments);
    if (segs < PLANT_LIMITS.segments[0] || segs > PLANT_LIMITS.segments[1]) { errors.push(`"${s.name}"의 마디 수는 1~12여야 합니다.`); continue; }
    if (!(s.length >= PLANT_LIMITS.length[0] && s.length <= PLANT_LIMITS.length[1])) { errors.push(`"${s.name}"의 길이는 2~140cm여야 합니다.`); continue; }
    if (!(s.radiusRoot >= PLANT_LIMITS.radius[0] && s.radiusRoot <= PLANT_LIMITS.radius[1] && s.radiusTip >= PLANT_LIMITS.radius[0] && s.radiusTip <= PLANT_LIMITS.radius[1])) {
      errors.push(`"${s.name}"의 반지름은 0.3~14cm여야 합니다.`); continue;
    }
    if (v3.len(s.direction) < 1e-6) { errors.push(`"${s.name}"의 방향이 0입니다.`); continue; }
    names.add(s.name);

    const pm = quatToMat3(parent.rotation);
    let root = v3.add(parent.head, mat3MulVec(pm, s.offset));
    if (surface) {
      const n = v3.norm(mat3MulVec(pm, s.normal ?? s.direction));
      // 저장한 자리는 원래 표면보다 PLANT_INSET 안쪽이었으므로, 그만큼 바깥 점에서 표면을 찾습니다.
      const a = v3.add(root, v3.scale(n, PLANT_INSET));
      let t = 0;
      for (let it = 0; it < 12; it++) {
        const d = surface(v3.add(a, v3.scale(n, t)));
        t -= d;
        t = Math.max(-0.8, Math.min(0.8, t));
        if (Math.abs(d) < 1e-6) break;
      }
      root = v3.add(a, v3.scale(n, t - PLANT_INSET));
    }
    let dir = v3.norm(mat3MulVec(pm, s.direction));
    const segLen = s.length / segs;
    let head = root;
    let parentName = s.parent;
    for (let i = 0; i < segs; i++) {
      const tail = v3.add(head, v3.scale(dir, segLen));
      const b = makeBone(segNames[i], parentName, head, tail);
      bones.push(b);
      byName.set(b.name, b);
      const r0 = s.radiusRoot + (s.radiusTip - s.radiusRoot) * (i / segs);
      // 둥근 원뿔은 두 반지름 차이가 길이보다 작아야 합니다.
      const r1 = Math.max(s.radiusRoot + (s.radiusTip - s.radiusRoot) * ((i + 1) / segs), r0 - 0.9 * segLen);
      if (s.width !== undefined && s.width > 0) {
        // 납작한 마디: 가운데 반폭·두께의 둥근 상자. 이웃 마디와 조금 겹치게 길이를 늘립니다.
        const wt = s.widthTip ?? s.width;
        const w = s.width + (wt - s.width) * ((i + 0.5) / segs);
        const th = Math.max(0.002, (r0 + r1) / 2);
        const half = segLen / 2 + th * 0.5;
        const hx = Math.max(w, th);
        parts.push({
          id: `${b.name}_0`, bone: b.name, shape: 'roundBox', offset: [0, segLen / 2, 0],
          rotation: quatAxisAngle([0, 1, 0], flatAngle(b) + ((s.twist ?? 0) * Math.PI) / 180),
          size: [hx, half, th, Math.min(th, hx, half) * 0.95], color: s.color,
          k: i === 0 ? Math.min(1.2 * th, 0.05) : 0.4 * th,
          weightBand: i === 0 ? 0.5 * th : 0.35 * th,
        });
      } else parts.push({
        id: `${b.name}_0`,
        bone: b.name,
        shape: 'roundCone',
        offset: [0, 0, 0],
        size: [segLen, r0, r1],
        color: s.color,
        // 첫 마디는 부모 몸에 넉넉히 녹여 붙이고, 사슬 안 마디는 작게 녹입니다.
        k: i === 0 ? Math.min(1.2 * r0, 0.05) : 0.4 * r0,
        weightBand: i === 0 ? 0.5 * r0 : 0.35 * r0,
      });
      head = tail;
      parentName = b.name;
      if (s.droop) dir = v3.norm(v3.add(dir, [0, -s.droop, 0]));
    }
  }
  return { bones, parts, errors };
}

/** 납작한 마디의 넓은 쪽(로컬 X)을 수평(본과 월드 위에 수직)으로 맞추는 본 축 회전각. 세로 본이면 0 */
function flatAngle(b: Bone): number {
  const up = quatRotate(quatConj(b.rotation), [0, 1, 0]);
  const w: Vec3 = [up[2], 0, -up[0]]; // up × Y (본 로컬)
  if (Math.hypot(w[0], w[2]) < 1e-6) return 0;
  return Math.atan2(-w[2], w[0]);
}

/** 몸 표면의 한 점과 바깥 방향(월드)을 부모 본 기준 심기 사양으로 바꿉니다. */
export function plantFromSurface(parent: Bone, point: Vec3, normal: Vec3, name: string): PlantSpec {
  const pm = quatToMat3(parent.rotation);
  // 뿌리를 표면보다 조금 안쪽에 둬서 녹아 붙게 합니다.
  const inset = v3.sub(point, v3.scale(normal, PLANT_INSET));
  return {
    name,
    parent: parent.name,
    offset: mat3TMulVec(pm, v3.sub(inset, parent.head)),
    direction: v3.norm(mat3TMulVec(pm, normal)),
    normal: v3.norm(mat3TMulVec(pm, normal)),
    length: 0.21,
    segments: 4,
    radiusRoot: 0.021,
    radiusTip: 0.0105,
    droop: 0,
    color: [0.55, 0.42, 0.62],
    motion: { kind: 'sway', stiffness: 0.5, damping: 0.3, gravity: 1 },
  };
}

/** 사슬 끝점(월드)을 옮겼을 때 방향·길이를 다시 구합니다. */
export function retargetTip(parent: Bone, spec: PlantSpec, tipWorld: Vec3): PlantSpec {
  const pm = quatToMat3(parent.rotation);
  const root = v3.add(parent.head, mat3MulVec(pm, spec.offset));
  const d = v3.sub(tipWorld, root);
  const len = v3.len(d);
  if (len < 1e-6) return spec;
  return {
    ...spec,
    direction: v3.norm(mat3TMulVec(pm, d)),
    length: Math.min(PLANT_LIMITS.length[1], Math.max(PLANT_LIMITS.length[0], len)),
  };
}
