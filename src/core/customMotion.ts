// 사용자 움직임(설계 JSON motions): 틀의 움직임 하나(base)를 바탕에 깔고, 본마다 사인파 회전을 더해 새 클립을 만듭니다.
//  예: 공 밀기 = 걷기를 거꾸로(reverse) + 머리 숙임(bias) + 뒷다리 들썩임(amp)
//      앞다리 비비기 = 정지 + 앞다리 마디를 서로 엇갈려 흔듦(phase)
// 회전은 본 로컬 축(본 방향이 +Y) 기준 도 단위이고, bone "root"는 몸 전체 위치(m)를 옮깁니다.
// 주기 안에 freq번 정수로 돌므로 클립 끝과 처음이 이어집니다.
// window [시작, 끝](주기 몫 0~1)을 주면 그 구간에서만 0 → 1 → 0으로 켜집니다(가장자리 0.06은 부드럽게).
// legs 틀은 gait(디딤·미끄럼·들림)와 feet(쌍마다 발끝 목표점)로 IK 걸음을 직접 정할 수 있습니다. 이때 키는 IK 전에 몸통·머리에 걸려 발이 땅에 남습니다.
// 이름이 틀 클립(Walk, Idle …)과 같으면 그 클립을 바꿉니다.
import type { Animator, ClipDef, ModeDef, Params, TemplateDef, TemplateId } from './creature.ts';
import { mirrorName } from './creature.ts';
import { type Quat, type Vec3, clamp, quatAxisAngle, quatMul } from './math.ts';
import type { PlantSpec } from './planted.ts';
import type { Pose } from './pose.ts';
import type { Skeleton } from './skeleton.ts';

export interface MotionKey {
  /** 본 이름 또는 "root"(몸 전체 이동) */
  bone: string;
  axis: 'x' | 'y' | 'z';
  /** 늘 더하는 값(도, root는 m) */
  bias?: number;
  /** 흔드는 폭(도, root는 m) */
  amp?: number;
  /** 주기 안에서 흔드는 횟수(정수, 기본 1) */
  freq?: number;
  /** 시작 위상 0~1 */
  phase?: number;
  /** true면 반대쪽 짝 본(Left↔Right, L↔R)에도 거울처럼 같은 움직임을 줍니다(좌우가 함께 날갯짓) */
  mirror?: boolean;
  /** [시작, 끝] 주기 몫: 이 구간에서만 켜집니다 */
  window?: [number, number];
}

/** legs 틀 걸음: 다리마다 디딤(stance) 동안 발이 slide 방향으로 밀리고, 나머지 동안 lift만큼 들려 돌아옵니다. */
export interface GaitSpec {
  /** 디딤 몫(0.3~0.9, 기본 0.6) */
  stance?: number;
  /** 디딤 처음 → 끝 사이 발 옮김(m, 왼쪽 기준, 걸음 위상 -0.5 → 0.5에 곱함). 앞으로 걸으면 [0, 0, -보폭] */
  slide?: Vec3;
  /** 들 때 최고 옮김(m, 보통 [0, 높이, 0]) */
  lift?: Vec3;
}

/** 다리 한 쌍의 발끝 목표점(왼쪽 기준, 오른쪽은 x를 뒤집음) */
export interface FootSpec {
  /** 쌍 번호(1 = 맨 앞) */
  pair: number;
  /** 발끝 자리(m). 없으면 걸음 발 자리 */
  at?: Vec3;
  /** true면 at의 z를 지금 엉덩이 z에서 잽니다 */
  atHipZ?: boolean;
  /** 이 쌍의 걸음 옮김(gait.slide·lift 대신) */
  slide?: Vec3;
  lift?: Vec3;
  /** 발 → 발목 방향(끝 마디 방향) */
  ankle?: Vec3;
  /** 무릎이 굽는 쪽 */
  pole?: Vec3;
  /** [시작, 끝] 구간에서만 걸음 발 자리에서 이 목표로 옮겨 갑니다 */
  window?: [number, number];
  /** 목표점 떨림: axis 축으로 amp(m)·sin(2π(freq·t + phase)), antiphase면 오른쪽은 반대 */
  stroke?: { axis: 'x' | 'y' | 'z'; amp: number; freq: number; phase?: number; antiphase?: boolean };
}

/** x가 [from, to] 안에서 가장자리 0.06 동안 부드럽게 0 → 1 → 0 */
export function during(x: number, from: number, to: number): number {
  const e = clamp(Math.min(x - from, to - x) / 0.06, 0, 1);
  return e * e * (3 - 2 * e);
}

/** legs 틀 animator에 넘기는 걸음 정보 */
export interface GaitDrive {
  /** 주기 몫 0~1 */
  phase: number;
  gait: GaitSpec;
  feet: FootSpec[];
  /** IK 전에 몸통·머리·root에 키를 겁니다 */
  pre: (pose: Pose) => void;
}

/** mirror 키를 짝 본 키와 함께 펼칩니다. 짝 본 축은 거울처럼 놓여 있어 y·z축 회전은 부호를 뒤집습니다. */
export function expandKeys(keys: MotionKey[]): MotionKey[] {
  const out: MotionKey[] = [];
  for (const { mirror, ...k } of keys) {
    out.push(k);
    if (!mirror || k.bone === 'root') continue;
    const twin = mirrorName(k.bone);
    if (twin === k.bone) continue;
    const sg = k.axis === 'x' ? 1 : -1;
    out.push({ ...k, bone: twin, ...(k.bias !== undefined ? { bias: sg * k.bias } : {}), ...(k.amp !== undefined ? { amp: sg * k.amp } : {}) });
  }
  return out;
}

export interface MotionSpec {
  /** 클립 이름(영문 대문자로 시작) */
  name: string;
  /** 바탕 움직임: 틀의 움직임 이름(still, walk, idle …) */
  base: string;
  /** 주기(초) */
  period: number;
  /** 바탕 움직임을 거꾸로 돌림(뒷걸음). 물리 사슬을 쓰는 chain·radial 틀에서는 쓰지 않습니다. */
  reverse?: boolean;
  keys: MotionKey[];
  /** legs 틀: IK 걸음(있으면 base 대신 이 걸음을 씀) */
  gait?: GaitSpec;
  /** legs 틀: 쌍마다 발끝 목표점 */
  feet?: FootSpec[];
}

export const MAX_MOTIONS = 6;
export const MAX_MOTION_KEYS = 24;
const PHYSICS_TEMPLATES: TemplateId[] = ['chain', 'radial'];
const MODE_PREFIX = 'custom:';

/** 설계 값 확인(고칠 문장 목록). 본 이름은 몸을 만든 뒤 motionBoneErrors가 봅니다. */
export function motionErrors(at: string, o: unknown, tpl: TemplateDef, params: Params): string[] {
  const e: string[] = [];
  if (!o || typeof o !== 'object') return [`${at}는 객체입니다.`];
  const m = o as Record<string, unknown>;
  for (const k of Object.keys(m)) if (!['name', 'base', 'period', 'reverse', 'keys', 'gait', 'feet'].includes(k)) e.push(`${at}에 알 수 없는 항목 "${k}"입니다.`);
  if (typeof m.name !== 'string' || !/^[A-Z][A-Za-z0-9]{0,23}$/.test(m.name)) e.push(`${at}.name은 영문 대문자로 시작하는 영문·숫자 24자 이하입니다(예: "Push").`);
  const isV3 = (v: unknown, lim: number) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Math.abs(x) <= lim);
  const isWin = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && x >= 0 && x <= 1) && (v[0] as number) < (v[1] as number);
  if (m.gait !== undefined || m.feet !== undefined) {
    if (tpl.id !== 'legs') e.push(`${at}: gait·feet는 legs 틀에서만 씁니다.`);
    if (m.reverse) e.push(`${at}: gait를 쓰면 reverse는 쓰지 않습니다(slide 부호로 정합니다).`);
    const g = (m.gait ?? {}) as Record<string, unknown>;
    if (typeof g !== 'object') e.push(`${at}.gait는 객체입니다.`);
    for (const k of Object.keys(g)) if (!['stance', 'slide', 'lift'].includes(k)) e.push(`${at}.gait에 알 수 없는 항목 "${k}"입니다.`);
    if (g.stance !== undefined && !(typeof g.stance === 'number' && g.stance >= 0.3 && g.stance <= 0.9)) e.push(`${at}.gait.stance는 0.3~0.9입니다.`);
    for (const k of ['slide', 'lift']) if (g[k] !== undefined && !isV3(g[k], 1)) e.push(`${at}.gait.${k}는 숫자 3개(-1~1m)입니다.`);
    if (m.feet !== undefined) {
      if (!Array.isArray(m.feet) || m.feet.length > 10) e.push(`${at}.feet는 10개 이하 배열입니다.`);
      else m.feet.forEach((f, i) => {
        const a = `${at}.feet[${i}]`;
        const F = f as Record<string, unknown>;
        if (!F || typeof F !== 'object') { e.push(`${a}는 객체입니다.`); return; }
        for (const k of Object.keys(F)) if (!['pair', 'at', 'atHipZ', 'slide', 'lift', 'ankle', 'pole', 'window', 'stroke'].includes(k)) e.push(`${a}에 알 수 없는 항목 "${k}"입니다.`);
        if (!(Number.isInteger(F.pair) && (F.pair as number) >= 1 && (F.pair as number) <= Math.round(params.legPairs ?? 0))) e.push(`${a}.pair는 1~${Math.round(params.legPairs ?? 0)}(다리 쌍 번호)입니다.`);
        for (const k of ['at', 'slide', 'lift']) if (F[k] !== undefined && !isV3(F[k], 3)) e.push(`${a}.${k}는 숫자 3개(-3~3m)입니다.`);
        for (const k of ['ankle', 'pole']) if (F[k] !== undefined && !isV3(F[k], 10)) e.push(`${a}.${k}는 방향 숫자 3개입니다.`);
        if (F.atHipZ !== undefined && typeof F.atHipZ !== 'boolean') e.push(`${a}.atHipZ는 true/false입니다.`);
        if (F.window !== undefined && !isWin(F.window)) e.push(`${a}.window는 [시작, 끝](0~1, 시작 < 끝)입니다.`);
        if (F.stroke !== undefined) {
          const S = F.stroke as Record<string, unknown>;
          if (!S || typeof S !== 'object' || !['x', 'y', 'z'].includes(S.axis as string) || !(typeof S.amp === 'number' && Math.abs(S.amp) <= 1) || !(Number.isInteger(S.freq) && (S.freq as number) >= 1 && (S.freq as number) <= 32)) e.push(`${a}.stroke는 {axis, amp(m), freq(1~32 정수), phase, antiphase}입니다.`);
        }
      });
    }
  }
  const modes = tpl.modes(params).map((x) => x.mode);
  if (!modes.includes(m.base as string)) e.push(`${at}.base는 ${modes.map((x) => `"${x}"`).join(', ')} 중 하나입니다.`);
  if (!(typeof m.period === 'number' && m.period >= 0.2 && m.period <= 10)) e.push(`${at}.period는 0.2~10초입니다.`);
  if (m.reverse !== undefined && typeof m.reverse !== 'boolean') e.push(`${at}.reverse는 true/false입니다.`);
  if (m.reverse && PHYSICS_TEMPLATES.includes(tpl.id)) e.push(`${at}.reverse는 물리 사슬 틀(${PHYSICS_TEMPLATES.join(', ')})에서 쓸 수 없습니다.`);
  if (!Array.isArray(m.keys) || m.keys.length > MAX_MOTION_KEYS) { e.push(`${at}.keys는 ${MAX_MOTION_KEYS}개 이하 배열입니다.`); return e; }
  m.keys.forEach((k, i) => {
    const a = `${at}.keys[${i}]`;
    if (!k || typeof k !== 'object') { e.push(`${a}는 객체입니다.`); return; }
    const o2 = k as Record<string, unknown>;
    if (o2.mirror !== undefined && typeof o2.mirror !== 'boolean') e.push(`${a}.mirror는 true/false입니다.`);
    for (const kk of Object.keys(o2)) if (!['bone', 'axis', 'bias', 'amp', 'freq', 'phase', 'mirror', 'window'].includes(kk)) e.push(`${a}에 알 수 없는 항목 "${kk}"입니다.`);
    if (o2.window !== undefined && !isWin(o2.window)) e.push(`${a}.window는 [시작, 끝](0~1, 시작 < 끝)입니다.`);
    if (typeof o2.bone !== 'string') e.push(`${a}.bone은 본 이름 또는 "root"입니다.`);
    if (!['x', 'y', 'z'].includes(o2.axis as string)) e.push(`${a}.axis는 "x", "y", "z" 중 하나입니다.`);
    const root = o2.bone === 'root';
    const lim = root ? 1 : 180;
    for (const kk of ['bias', 'amp'] as const) if (o2[kk] !== undefined && !(typeof o2[kk] === 'number' && Math.abs(o2[kk] as number) <= lim)) e.push(`${a}.${kk}는 ${root ? '-1~1m' : '-180~180도'}입니다.`);
    if (o2.freq !== undefined && !(Number.isInteger(o2.freq) && (o2.freq as number) >= 1 && (o2.freq as number) <= 32)) e.push(`${a}.freq는 1~32 정수입니다.`);
    if (o2.phase !== undefined && !(typeof o2.phase === 'number' && o2.phase >= 0 && o2.phase <= 1)) e.push(`${a}.phase는 0~1입니다.`);
  });
  return e;
}

export function cloneMotion(m: MotionSpec): MotionSpec {
  const cp = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
  return { name: m.name, base: m.base, period: m.period, ...(m.reverse ? { reverse: true } : {}), keys: m.keys.map((k) => ({ ...k })), ...(m.gait ? { gait: cp(m.gait) } : {}), ...(m.feet ? { feet: cp(m.feet) } : {}) };
}

/** 몸을 만든 뒤: 없는 본 이름 */
export function motionBoneErrors(motions: MotionSpec[], boneNames: string[]): string[] {
  const set = new Set(boneNames);
  const e: string[] = [];
  for (const m of motions) for (const k of expandKeys(m.keys)) if (k.bone !== 'root' && !set.has(k.bone)) e.push(`motions "${m.name}"의 본 "${k.bone}"이 뼈대에 없습니다.`);
  return e;
}

const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as const;

/** 틀에 사용자 움직임을 더한 틀(클립·화면 버튼·자세). 움직임이 없으면 그대로 돌려줍니다. */
export function withMotions(tpl: TemplateDef, motions: MotionSpec[] | undefined): TemplateDef {
  if (!motions?.length) return tpl;
  const extraClips: ClipDef[] = motions.map((m) => ({ name: m.name, mode: MODE_PREFIX + m.name, period: m.period }));
  const extraModes: ModeDef[] = motions.map((m) => ({ mode: MODE_PREFIX + m.name, label: m.name }));
  return {
    ...tpl,
    // 이름이 같은 틀 클립은 사용자 움직임으로 바꿉니다.
    clips: (p) => [...tpl.clips(p).filter((c) => !motions.some((m) => m.name === c.name)), ...extraClips],
    modes: (p) => [...tpl.modes(p), ...extraModes],
    animator: (sk: Skeleton, p: Params, plants: PlantSpec[]): Animator => {
      const inner = tpl.animator(sk, p, plants);
      const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
      const keysOf = new Map(motions.map((m) => [m, expandKeys(m.keys)]));
      const basePeriod = (mode: string) => tpl.clips(p).find((c) => c.mode === mode)?.period ?? 1;
      return {
        parents: inner.parents,
        get colliders() { return inner.colliders; },
        set colliders(v) { inner.colliders = v; },
        poseAt(t: number, mode: string, opt?: { armsDown?: number }): Pose {
          const m = mode.startsWith(MODE_PREFIX) ? motions.find((x) => MODE_PREFIX + x.name === mode) : undefined;
          if (!m) return inner.poseAt(t, mode, opt);
          const ph = t / m.period;
          const frac = ph - Math.floor(ph);
          const ik = inner.ikBones;
          const apply = (pose: Pose, pick: (k: MotionKey) => boolean) => applyKeys(pose, keysOf.get(m)!.filter(pick), ph, frac, idx);
          if ((m.gait || m.feet) && inner.ikBones) {
            // IK 걸음: 몸통·머리·root 키를 IK 전에 걸고, 다리 본 키는 IK 뒤에 더합니다.
            const drive: GaitDrive = { phase: frac, gait: m.gait ?? {}, feet: m.feet ?? [], pre: (pose) => apply(pose, (k) => k.bone === 'root' || !ik?.has(idx.get(k.bone) ?? -1)) };
            const pose = inner.poseAt(t, m.base, { ...opt, gait: drive });
            apply(pose, (k) => k.bone !== 'root' && !!ik?.has(idx.get(k.bone) ?? -1));
            return pose;
          }
          // 바탕 움직임을 이 주기에 맞춰 늘이거나 줄입니다. 거꾸로면 큰 수에서 빼서 시간을 되돌립니다(상태 없는 틀만).
          const bp = basePeriod(m.base);
          let bt = (t * bp) / m.period;
          if (m.reverse) bt = bp * 1000 - bt;
          const pose = inner.poseAt(bt, m.base, opt);
          apply(pose, () => true);
          return pose;
        },
      };
    },
  };
}

/** 키들을 자세에 더합니다(같은 본은 적은 순서대로 곱함). */
function applyKeys(pose: Pose, keys: MotionKey[], ph: number, frac: number, idx: Map<string, number>) {
          for (const k of keys) {
            let v = (k.bias ?? 0) + (k.amp ?? 0) * Math.sin(2 * Math.PI * ((k.freq ?? 1) * ph + (k.phase ?? 0)));
            if (k.window) v *= during(frac, k.window[0], k.window[1]);
            if (k.bone === 'root') {
              const a = k.axis === 'x' ? 0 : k.axis === 'y' ? 1 : 2;
              pose.rootOffset = [...pose.rootOffset] as typeof pose.rootOffset;
              pose.rootOffset[a] += v;
              continue;
            }
            const bi = idx.get(k.bone);
            if (bi === undefined) continue;
            const q: Quat = quatAxisAngle([...AXIS[k.axis]], (v * Math.PI) / 180);
            const cur = pose.local.get(bi);
            pose.local.set(bi, cur ? quatMul(cur, q) : q);
          }
}
