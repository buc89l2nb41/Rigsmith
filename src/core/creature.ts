// 생물 틀 공통 구조. 사람형과 비사람형 틀(사슬, 방사형, 다리, 척추 파동, 가지)이 같은 모양으로 들어옵니다.
// 틀 하나 = 매개변수 정의 + 뼈대·부품 만들기 + 움직임(자세를 시간으로 푸는 것) + 구울 클립 목록.
// 내보내기·검사·화면·스프라이트는 이 구조만 보고 동작합니다.
import { type Quat, type Vec3, quatAxisAngle, quatConj, quatMul, quatNorm, v3 } from './math.ts';
import { MotionRig } from './motion.ts';
import { type Part, type ShapeKind, prepareParts, sceneDistance } from './parts.ts';
import { type PlantSpec, plantBones } from './planted.ts';
import type { PartPattern } from './pattern.ts';
import { type ProfileSpec, profileErrors, profileMinThickness, profileToSize } from './profile.ts';
import { type Pose, localRotForDirection, parentIndices } from './pose.ts';
import { type PartSpec, type Skeleton, placeParts } from './skeleton.ts';

export type TemplateId = 'humanoid' | 'chain' | 'radial' | 'legs' | 'spineWave' | 'branch';
export const TEMPLATE_IDS: TemplateId[] = ['humanoid', 'chain', 'radial', 'legs', 'spineWave', 'branch'];

export interface ParamDef {
  key: string;
  label: string;
  /** m: 미터(화면 cm), count: 개수(정수), deg: 도, ratio: 비율, flag: 0/1 */
  unit: 'm' | 'count' | 'deg' | 'ratio' | 'flag';
  min: number;
  max: number;
  step: number;
  default: number;
  /** 설명(에이전트 형식 설명에 들어감) */
  note?: string;
  /** 세부 값: 화면에서는 접힌 칸에 두고, 설계 JSON에는 기본값과 다를 때만 적습니다. */
  detail?: boolean;
}

export interface ClipDef { name: string; mode: string; period: number }
export interface ModeDef { mode: string; label: string }

export interface Animator {
  readonly parents: Int32Array;
  /** 시간 t(초)의 자세. 같은 t·같은 시작 상태면 같은 자세입니다. 물리 상태는 t까지 1/60초 간격으로 따라잡습니다. */
  poseAt(t: number, mode: string, opt?: { armsDown?: number; gait?: unknown }): Pose;
  /** 화면 미리보기에서 부딪히는 공(XPBD 사슬이 피해 휩니다). 구운 클립에는 쓰지 않습니다. */
  colliders?: { c: Vec3; r: number }[];
  /** IK로 맞추는 본(legs 틀 다리). 있으면 사용자 움직임의 gait·feet를 받습니다(customMotion.ts GaitDrive). */
  readonly ikBones?: Set<number>;
}

export type Params = Record<string, number>;
export type Colors = Record<string, Vec3>;

export interface TemplateDef {
  id: TemplateId;
  label: string;
  /** 예: "뱀, 촉수 하나" */
  examples: string;
  params: ParamDef[];
  palette: { key: string; label: string; default: string }[];
  /** 매개변수에 따라 달라질 수 있는 구울 클립 */
  clips(p: Params): ClipDef[];
  /** 화면 움직임 버튼(정지 포함) */
  modes(p: Params): ModeDef[];
  /** 매개변수가 서로 맞지 않으면 고칠 문장들(예: 본이 너무 많음) */
  validate?(p: Params): string[];
  build(p: Params, colors: Colors, helpers: boolean): { skeleton: Skeleton; specs: PartSpec[] };
  animator(sk: Skeleton, p: Params, plants: PlantSpec[]): Animator;
  /** 바인드 자세의 기준 자세 이름(사람형은 T) */
  bindPose: string;
  /** 물에 떠 있는 생물(땅에 닿는 점 없음) */
  floats?: boolean;
}

/**
 * 자유 부품: 설계 JSON의 parts. id가 틀(또는 심은 사슬)의 부품 id와 같으면 그 부품을 바꾸고(적은 항목만), remove면 뺍니다.
 * 새 id면 더합니다(이때 bone, shape, size가 있어야 함). 위치·회전은 붙는 본의 로컬 좌표(본 방향이 +Y)입니다.
 */
export interface PartEdit {
  id: string;
  remove?: boolean;
  bone?: string;
  shape?: ShapeKind;
  /** 본 머리 기준 위치(m, 본 로컬) */
  offset?: Vec3;
  /** 본 로컬 회전(도, X → Y → Z 순서) */
  rotation?: Vec3;
  /** 도형 크기(m). capsule [길이, 반지름], ellipsoid [x, y, z 반지름], roundCone [길이, 아래 반지름, 위 반지름], roundBox [x, y, z 반 크기, 모서리 반경] */
  size?: number[];
  /** 선형 rgb(설계 JSON에는 "#rrggbb") */
  color?: Vec3;
  /** 녹여 붙이는 반경(m) */
  k?: number;
  /** 웨이트가 섞이는 띠 폭(m) */
  band?: number;
  /** shape "profile"(윤곽 껍질)의 조절점·각짐·홈. size 대신 씁니다. */
  profile?: ProfileSpec;
  /** 둘째 색 무늬(띠·줄·점·홈) */
  pattern?: PartPattern;
  /** true면 왼쪽·오른쪽 짝을 하나 더 만듭니다(X를 뒤집고, 본 이름의 Left/Right·L/R을 바꿈) */
  mirror?: boolean;
  /** 로우폴리 부품별에서 고리 각 수(3~64). 있으면 고리를 이은 매끈한 조각으로 만듭니다. */
  facets?: number;
  /** 윤곽 껍질 facets의 고리 줄 수(2~64) */
  rows?: number;
}

/** 본·부품 이름의 왼쪽/오른쪽을 바꿉니다. 바뀌지 않으면 같은 이름(가운데 본)을 돌려줍니다. */
export function mirrorName(n: string): string {
  if (n.startsWith('Left')) return 'Right' + n.slice(4);
  if (n.startsWith('Right')) return 'Left' + n.slice(5);
  const sw = (c: string) => (c === 'L' ? 'R' : 'L');
  let m = /^(Leg|Arm)([LR])(.*)$/.exec(n);
  if (m) return m[1] + sw(m[2]) + m[3];
  m = /^(.*[a-z0-9])([LR])((?:_\w*)?)$/.exec(n); // FinL, Head_eyeL, Horn_L 같은 끝 L/R
  if (m) return m[1] + sw(m[2]) + m[3];
  m = /^(.*_)([LR])$/.exec(n);
  if (m) return m[1] + sw(m[2]);
  return n;
}

/** mirror: true인 항목을 짝과 함께 펼칩니다. 짝은 위치 X·회전 Y·Z를 뒤집습니다(본 로컬 축이 좌우 대칭이라 그대로 맞음). */
export function expandMirrors(edits: PartEdit[]): PartEdit[] {
  const out: PartEdit[] = [];
  for (const e of edits) {
    const { mirror, ...base } = e;
    out.push(base);
    if (!mirror) continue;
    const bone = base.bone === undefined ? undefined : mirrorName(base.bone);
    let id = mirrorName(base.id);
    if (id === base.id) id = base.id + 'M';
    out.push({
      ...base, id, bone,
      offset: base.offset ? [-base.offset[0], base.offset[1], base.offset[2]] : base.offset,
      rotation: base.rotation ? [base.rotation[0], -base.rotation[1], -base.rotation[2]] : base.rotation,
      // 세로 홈 각도도 좌우를 바꿉니다(0 = 왼쪽 ↔ 180 = 오른쪽).
      profile: base.profile?.lines ? { ...base.profile, lines: base.profile.lines.map((l) => ({ ...l, angle: 180 - l.angle })) } : base.profile,
    });
  }
  return out;
}

/** 도형별 size 숫자 수. profile은 size 대신 profile 값을 씁니다(0). */
export const SHAPE_SIZE_LEN: Record<ShapeKind, number> = { capsule: 2, ellipsoid: 3, roundCone: 3, roundBox: 4, profile: 0 };
/** 화면 셰이더가 담을 수 있는 윤곽 껍질 수(조절점 8개 기준) */
export const MAX_PROFILE_PARTS = 6;

export function eulerDegToQuat(e: Vec3): Quat {
  const r = e.map((x) => (x * Math.PI) / 180);
  return quatNorm(quatMul(quatMul(quatAxisAngle([1, 0, 0], r[0]), quatAxisAngle([0, 1, 0], r[1])), quatAxisAngle([0, 0, 1], r[2])));
}

/** 크기 값이 도형에 맞는지(고칠 문장 목록) */
export function partSizeErrors(at: string, shape: ShapeKind, size: number[]): string[] {
  if (shape === 'profile') return [];
  const n = SHAPE_SIZE_LEN[shape];
  if (size.length !== n) return [`${at}.size는 ${shape}에서 숫자 ${n}개입니다.`];
  if (size.some((x) => !(x > 0.0005 && x <= 2))) return [`${at}.size 값은 0.0005~2m여야 합니다.`];
  if (shape === 'roundCone' && Math.abs(size[1] - size[2]) >= size[0]) return [`${at}: roundCone은 두 반지름 차이가 길이보다 작아야 합니다.`];
  if (shape === 'roundBox' && size[3] > Math.min(size[0], size[1], size[2])) return [`${at}: roundBox 모서리 반경은 가장 짧은 반 크기 이하여야 합니다.`];
  return [];
}

/** 자유 부품을 부품 목록에 적용합니다. 잘못된 것은 건너뛰고 이유를 돌려줍니다. */
export function applyPartEdits(sk: Skeleton, specs: PartSpec[], edits: PartEdit[], defaultColor: Vec3): string[] {
  const errors: string[] = [];
  const bones = new Set(sk.bones.map((b) => b.name));
  for (const e of expandMirrors(edits)) {
    const at = `parts "${e.id}"`;
    const i = specs.findIndex((s) => s.id === e.id);
    if (e.bone !== undefined && !bones.has(e.bone)) { errors.push(`${at}의 본 "${e.bone}"이 없습니다.`); continue; }
    if (e.remove) {
      if (i < 0) errors.push(`${at}: 뺄 부품이 없습니다(틀·심은 사슬의 부품 id를 적으세요).`);
      else specs.splice(i, 1);
      continue;
    }
    if (i >= 0) {
      const s = { ...specs[i] };
      if (e.bone) s.bone = e.bone;
      if (e.shape) s.shape = e.shape;
      if (e.offset) s.offset = e.offset;
      if (e.rotation) s.rotation = eulerDegToQuat(e.rotation);
      if (e.size) s.size = e.size;
      if (e.color) s.color = e.color;
      if (e.k !== undefined) s.k = e.k;
      if (e.band !== undefined) s.weightBand = e.band;
      if (e.pattern) s.pattern = e.pattern;
      if (e.facets) { s.facets = e.facets; s.rows = e.rows; }
      if (s.shape === 'profile') {
        if (!e.profile) { errors.push(`${at}: shape "profile"에는 profile 값이 있어야 합니다.`); continue; }
        const pe = profileErrors(at, e.profile);
        if (pe.length) { errors.push(...pe); continue; }
        s.size = profileToSize(e.profile);
        s.profile = e.profile;
        if (e.k === undefined) s.k = 0.3 * profileMinThickness(s.size);
        if (e.band === undefined) s.weightBand = 0.1 * profileMinThickness(s.size);
      }
      const se = partSizeErrors(at, s.shape, s.size);
      if (se.length) { errors.push(...se); continue; }
      specs[i] = s;
    } else {
      if (e.shape === 'profile') {
        if (!e.bone || !e.profile) { errors.push(`${at}: 새 윤곽 껍질에는 bone과 profile이 있어야 합니다.`); continue; }
        const pe = profileErrors(at, e.profile);
        if (pe.length) { errors.push(...pe); continue; }
        if (specs.filter((x) => x.shape === 'profile').length >= MAX_PROFILE_PARTS) { errors.push(`${at}: 윤곽 껍질은 ${MAX_PROFILE_PARTS}개까지입니다.`); continue; }
        const size = profileToSize(e.profile);
        specs.push({
          id: e.id, bone: e.bone, shape: 'profile', offset: e.offset ?? [0, 0, 0], rotation: e.rotation ? eulerDegToQuat(e.rotation) : undefined,
          // 껍질은 다리 뿌리 같은 이웃 부위를 덮기 쉬워, 웨이트 띠 기본값을 녹임 반경보다 좁게(가장 얇은 곳의 0.1배) 둡니다.
          size, color: e.color ?? defaultColor, k: e.k ?? 0.3 * profileMinThickness(size), weightBand: e.band ?? 0.1 * profileMinThickness(size), pattern: e.pattern,
          profile: e.profile, ...(e.facets ? { facets: e.facets, rows: e.rows } : {}),
        });
        continue;
      }
      if (!e.bone || !e.shape || !e.size) { errors.push(`${at}: 새 부품에는 bone, shape, size가 있어야 합니다(바꾸려던 것이면 id가 틀 부품과 같아야 합니다).`); continue; }
      const se = partSizeErrors(at, e.shape, e.size);
      if (se.length) { errors.push(...se); continue; }
      const minS = Math.min(...e.size.slice(0, e.shape === 'capsule' ? 2 : 3));
      specs.push({
        id: e.id, bone: e.bone, shape: e.shape, offset: e.offset ?? [0, 0, 0], rotation: e.rotation ? eulerDegToQuat(e.rotation) : undefined,
        size: e.size, color: e.color ?? defaultColor, k: e.k ?? 0.3 * minS, weightBand: e.band, pattern: e.pattern,
        ...(e.facets ? { facets: e.facets, rows: e.rows } : {}),
      });
    }
  }
  return errors;
}

export interface CreatureBuild {
  template: TemplateId;
  params: Params;
  skeleton: Skeleton;
  specs: PartSpec[];
  parts: Part[];
  plantErrors: string[];
  /** 자유 부품 중 적용하지 못한 것의 이유 */
  partErrors: string[];
  templateBoneCount: number;
  helpers: boolean;
}

export function defaultParams(t: TemplateDef): Params {
  return Object.fromEntries(t.params.map((d) => [d.key, d.default]));
}

/** 틀로 뼈대·부품을 만든 뒤 심은 사슬을 하나씩 붙입니다(뿌리는 앞서 쌓인 몸 표면에). */
export function buildWithTemplate(t: TemplateDef, p: Params, plants: PlantSpec[], colors: Colors, helpers: boolean, parts: PartEdit[] = []): CreatureBuild {
  const { skeleton, specs } = t.build(p, colors, helpers);
  const templateBoneCount = skeleton.bones.length;
  const plantErrors: string[] = [];
  for (const spec of plants) {
    const pps = prepareParts(placeParts(skeleton, specs));
    const pr = plantBones(skeleton, [spec], (q) => sceneDistance(pps, q));
    skeleton.bones.push(...pr.bones);
    specs.push(...pr.parts);
    plantErrors.push(...pr.errors);
  }
  // 자유 부품은 심은 사슬까지 붙인 뒤에 적용합니다(사슬 본에도 붙일 수 있게).
  const partErrors = applyPartEdits(skeleton, specs, parts, Object.values(colors)[0] ?? [0.7, 0.7, 0.7]);
  return { template: t.id, params: p, skeleton, specs, parts: placeParts(skeleton, specs), plantErrors, partErrors, templateBoneCount, helpers };
}

/** 심은 사슬이 틀 본 아래에 매달려 있고, 틀 본이 그대로인지 봅니다(사람형 checkTemplateIntact와 같은 뜻). */
export function checkCreatureIntact(t: TemplateDef, b: CreatureBuild, colors: Colors): string[] {
  const reasons: string[] = [];
  const fresh = t.build(b.params, colors, b.helpers).skeleton.bones;
  const byName = new Map(b.skeleton.bones.map((x) => [x.name, x]));
  for (const f of fresh) {
    const x = byName.get(f.name);
    if (!x) { reasons.push(`틀 본 ${f.name}이 없습니다.`); continue; }
    if (x.parent !== f.parent) reasons.push(`틀 본 ${f.name}의 부모가 바뀌었습니다.`);
    if (v3.len(v3.sub(x.head, f.head)) > 1e-9 || v3.len(v3.sub(x.tail, f.tail)) > 1e-9) reasons.push(`틀 본 ${f.name}의 위치가 바뀌었습니다.`);
  }
  return [...b.plantErrors, ...reasons];
}

// ---------------------------------------------------------------- 자세 도우미

/**
 * 사슬 본들을 원하는 월드 점(points[0] = 첫 본 머리, points[k+1] = k번째 본 꼬리)을 향하게 로컬 회전을 정합니다.
 * parentSkinQ: 첫 본의 부모 스키닝 회전(이미 정해진 자세). 한 번에 풀어 O(본 수)입니다.
 */
export function aimChain(sk: Skeleton, pose: Pose, bones: number[], points: Vec3[], parentSkinQ: Quat) {
  let pq = parentSkinQ;
  bones.forEach((bi, k) => {
    const b = sk.bones[bi];
    const dir = v3.sub(points[k + 1], points[k]);
    if (v3.len(dir) < 1e-9) return;
    const lq = localRotForDirection(b.rotation, pq, dir);
    pose.local.set(bi, lq);
    pq = quatNorm(quatMul(quatMul(quatMul(pq, b.rotation), lq), quatConj(b.rotation)));
  });
}

/** 부모 스키닝 회전을 바로 구합니다(부모 쪽 로컬 회전이 이미 pose에 있을 때). */
export function skinQOf(sk: Skeleton, pose: Pose, parents: Int32Array, bone: number): Quat {
  const chain: number[] = [];
  for (let b = bone; b >= 0; b = parents[b]) chain.push(b);
  let q: Quat = [0, 0, 0, 1];
  for (let k = chain.length - 1; k >= 0; k--) {
    const bi = chain[k];
    const b = sk.bones[bi];
    const lq = pose.local.get(bi) ?? [0, 0, 0, 1];
    q = quatNorm(quatMul(quatMul(quatMul(q, b.rotation), lq), quatConj(b.rotation)));
  }
  return q;
}

// ---------------------------------------------------------------- XPBD 사슬

export const SIM_DT = 1 / 60;

/** 사슬 점 상태. pos[0]은 뿌리(매 단계 밖에서 정해 줌) */
export interface ChainState { pos: Vec3[]; prev: Vec3[] }

export interface ChainParams {
  /** 마디 길이 */
  lens: number[];
  /** 점마다 반지름(땅·공과 부딪힐 때) */
  radii: number[];
  /** 쉬는 모양 쪽으로 당기는 굽힘 제약의 유연함(0 = 단단함). XPBD compliance(m/N에 해당하는 값) */
  bendCompliance: number;
  /** 속도 감쇠(0~1, 한 단계에 줄이는 비율) */
  damping: number;
  /** 중력 배율 */
  gravity: number;
  /** 땅 높이(없으면 땅 없음) */
  ground?: number;
  /** 부딪히는 공 */
  spheres?: { c: Vec3; r: number }[];
}

export function initChain(points: Vec3[]): ChainState {
  return { pos: points.map((p) => [...p] as Vec3), prev: points.map((p) => [...p] as Vec3) };
}

/**
 * XPBD 한 단계(dt = SIM_DT). 제약: 마디 길이(단단함), 쉬는 방향 굽힘(restDirs[k] = k번째 마디의 원하는 방향, compliance),
 * 땅·공 충돌. 반복 6번. 같은 입력이면 같은 결과입니다.
 */
export function stepChain(st: ChainState, root: Vec3, restDirs: Vec3[], cp: ChainParams) {
  const dt = SIM_DT;
  const n = st.pos.length;
  const g = -9.8 * cp.gravity * dt * dt;
  for (let k = 1; k < n; k++) {
    const p = st.pos[k];
    const v = v3.scale(v3.sub(p, st.prev[k]), 1 - cp.damping);
    st.prev[k] = p;
    st.pos[k] = [p[0] + v[0], p[1] + v[1] + g, p[2] + v[2]];
  }
  st.pos[0] = root;
  st.prev[0] = root;
  const alpha = cp.bendCompliance / (dt * dt);
  for (let it = 0; it < 6; it++) {
    for (let k = 1; k < n; k++) {
      // 굽힘: k번째 점이 (k-1)번째 점 + 쉬는 방향 × 길이 자리로 가려는 제약(XPBD, 점 하나만 움직임)
      const want = v3.add(st.pos[k - 1], v3.scale(restDirs[k - 1], cp.lens[k - 1]));
      const d = v3.sub(want, st.pos[k]);
      const c = v3.len(d);
      if (c > 1e-12) {
        const lambda = c / (1 + alpha);
        st.pos[k] = v3.add(st.pos[k], v3.scale(d, lambda / c));
      }
      // 길이: 단단하게
      const e = v3.sub(st.pos[k], st.pos[k - 1]);
      const l = v3.len(e) || 1e-9;
      st.pos[k] = v3.add(st.pos[k - 1], v3.scale(e, cp.lens[k - 1] / l));
      // 충돌
      if (cp.ground !== undefined) {
        const lo = cp.ground + cp.radii[k];
        if (st.pos[k][1] < lo) st.pos[k] = [st.pos[k][0], lo, st.pos[k][2]];
      }
      for (const s of cp.spheres ?? []) {
        const q = v3.sub(st.pos[k], s.c);
        const ql = v3.len(q);
        const rr = s.r + cp.radii[k];
        if (ql < rr && ql > 1e-9) st.pos[k] = v3.add(s.c, v3.scale(q, rr / ql));
      }
    }
  }
}

/** 물리 상태를 들고 시간 t까지 고정 간격으로 따라잡는 도우미. t가 되감기면 처음부터 다시 합니다. */
export class SimClock {
  time = 0;
  /** 따라잡은 단계 수만큼 step을 부릅니다. 리셋이 필요하면 reset()이 먼저 불립니다. */
  advance(t: number, reset: () => void, step: (time: number) => void) {
    if (t < this.time - 1e-9) { this.time = 0; reset(); }
    if (t - this.time > 6) { this.time = t - 6; reset(); }
    while (this.time + SIM_DT <= t + 1e-9) {
      this.time += SIM_DT;
      step(this.time);
    }
  }
}

/** 틀 공통: 심은 사슬(흔들림·회전)을 자세에 더합니다. 사람형 움직임의 사슬 물리를 그대로 씁니다. */
export class PlantLayer {
  private rig: MotionRig;
  constructor(sk: Skeleton, plants: PlantSpec[], private size: number) { this.rig = new MotionRig(sk, plants); }
  apply(pose: Pose, t: number) { this.rig.applyPlants(pose, t, this.size); }
}

export { parentIndices };
