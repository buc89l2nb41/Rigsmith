// 설계 JSON: 캐릭터 하나를 다시 만들 수 있는 원본입니다. 같은 설계 JSON이면 같은 메시·웨이트·GLB가 나옵니다.
// 에이전트(MCP)가 쓰는 형식이라, 잘못된 곳은 고칠 수 있는 문장으로 돌려줍니다.
import { DEFAULT_HUMANOID, HUMANOID_PARAM_RANGES, type HumanoidParams, buildHumanoid } from './humanoid.ts';
import type { Vec3 } from './math.ts';
import { PLANT_LIMITS, type MotionRule, type PlantSpec } from './planted.ts';
import { STYLES, type Style } from './lowpoly.ts';

export const DESIGN_FORMAT = 'rigsmith.design';
export const DESIGN_VERSION = 1;

/** 몸 색. "#rrggbb" */
export interface Palette { skin: string; shirt: string; pants: string; shoes: string }
export const DEFAULT_PALETTE: Palette = { skin: '#ebc5b1', shirt: '#a2bcdd', pants: '#9599aa', shoes: '#c4a28b' };

export interface Design {
  format: typeof DESIGN_FORMAT;
  version: number;
  name: string;
  /** 지금은 사람형만 있습니다. */
  template: 'humanoid';
  /** 표면 스타일: "clay"(클레이), "lowpolyPieces"(도형풍 조각), "lowpolyJoined"(도형풍 이은). 뼈대·웨이트 기준·움직임은 같습니다. */
  style: Style;
  /** 체형(단위 m, 벌림만 도). 빠진 값은 기본 사람(키 1.75m) 값으로 채웁니다. */
  body: HumanoidParams;
  palette: Palette;
  /** 심은 본 사슬(단위 m). */
  plants: PlantSpec[];
  /** 관절 보조 본을 넣을지(GLB는 있음·없음 두 판을 모두 냅니다). */
  helpers: boolean;
  /** 사람이 적는 메모(검사에 쓰지 않음) */
  notes?: string;
}

export function defaultDesign(name = 'Character'): Design {
  return { format: DESIGN_FORMAT, version: DESIGN_VERSION, name, template: 'humanoid', style: 'clay', body: { ...DEFAULT_HUMANOID }, palette: { ...DEFAULT_PALETTE }, plants: [], helpers: true };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);

export function hexToRgb(h: string): Vec3 {
  // 화면 색(sRGB)을 셰이더가 쓰는 선형 색으로 바꿉니다.
  const c = [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16) / 255);
  return c.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)) as Vec3;
}
export function rgbToHex(c: Vec3): string {
  return '#' + c.map((x) => {
    const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(1, s)) * 255).toString(16).padStart(2, '0');
  }).join('');
}

export interface ParseResult { design: Design | null; errors: string[]; warnings: string[] }

/** 설계 JSON(문자열 또는 객체)을 읽어 검사합니다. 고칠 곳은 errors, 그냥 채운 곳은 warnings에 적습니다. */
export function parseDesign(input: unknown): ParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let raw: unknown = input;
  if (typeof input === 'string') {
    try { raw = JSON.parse(input); } catch (e) { return { design: null, errors: [`JSON으로 읽을 수 없습니다: ${String(e)}`], warnings }; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { design: null, errors: ['설계는 JSON 객체여야 합니다.'], warnings };
  const o = raw as Record<string, unknown>;
  const d = defaultDesign();
  const known = new Set(['format', 'version', 'name', 'template', 'style', 'body', 'palette', 'plants', 'helpers', 'notes']);
  for (const k of Object.keys(o)) if (!known.has(k)) errors.push(`알 수 없는 항목 "${k}"입니다. 쓸 수 있는 항목: ${[...known].join(', ')}`);
  if (o.format !== undefined && o.format !== DESIGN_FORMAT) errors.push(`format은 "${DESIGN_FORMAT}"이어야 합니다.`);
  if (o.version !== undefined && o.version !== DESIGN_VERSION) errors.push(`version은 ${DESIGN_VERSION}이어야 합니다.`);
  if (o.name !== undefined) {
    if (typeof o.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(o.name)) errors.push('name은 영문자로 시작하는 영문·숫자·밑줄 1~40자여야 합니다(파일 이름에 씁니다).');
    else d.name = o.name;
  } else warnings.push('name이 없어 "Character"로 둡니다.');
  if (o.template !== undefined && o.template !== 'humanoid') errors.push('template은 지금 "humanoid"만 있습니다.');
  if (o.style !== undefined) {
    if (!STYLES.includes(o.style as Style)) errors.push(`style은 ${STYLES.map((x) => `"${x}"`).join(', ')} 중 하나여야 합니다.`);
    else d.style = o.style as Style;
  }
  if (o.helpers !== undefined) {
    if (typeof o.helpers !== 'boolean') errors.push('helpers는 true 또는 false여야 합니다.');
    else d.helpers = o.helpers;
  }
  if (o.notes !== undefined) {
    if (typeof o.notes !== 'string') errors.push('notes는 문자열이어야 합니다.');
    else d.notes = o.notes;
  }
  // 체형
  if (o.body !== undefined) {
    if (!o.body || typeof o.body !== 'object' || Array.isArray(o.body)) errors.push('body는 객체여야 합니다.');
    else {
      const b = o.body as Record<string, unknown>;
      for (const k of Object.keys(b)) {
        if (!(k in HUMANOID_PARAM_RANGES)) { errors.push(`body에 알 수 없는 항목 "${k}"입니다. 쓸 수 있는 항목: ${Object.keys(HUMANOID_PARAM_RANGES).join(', ')}`); continue; }
        const key = k as keyof HumanoidParams;
        const v = b[k];
        const [lo, hi] = HUMANOID_PARAM_RANGES[key];
        if (!isNum(v)) errors.push(`body.${k}는 숫자여야 합니다(단위 ${key === 'fingerSpread' ? '도' : 'm'}).`);
        else if (v < lo || v > hi) errors.push(`body.${k} = ${v}가 범위 ${lo}~${hi}${key === 'fingerSpread' ? '도' : 'm'} 밖입니다.`);
        else d.body[key] = v;
      }
    }
  }
  // 색
  if (o.palette !== undefined) {
    if (!o.palette || typeof o.palette !== 'object') errors.push('palette는 객체여야 합니다.');
    else {
      const p = o.palette as Record<string, unknown>;
      for (const k of Object.keys(p)) {
        if (!(k in DEFAULT_PALETTE)) { errors.push(`palette에 알 수 없는 항목 "${k}"입니다. 쓸 수 있는 항목: ${Object.keys(DEFAULT_PALETTE).join(', ')}`); continue; }
        if (!isHex(p[k])) errors.push(`palette.${k}는 "#rrggbb" 형식이어야 합니다.`);
        else d.palette[k as keyof Palette] = p[k] as string;
      }
    }
  }
  // 심은 본
  if (o.plants !== undefined) {
    if (!Array.isArray(o.plants)) errors.push('plants는 배열이어야 합니다.');
    else o.plants.forEach((x, i) => {
      const at = `plants[${i}]`;
      if (!x || typeof x !== 'object') { errors.push(`${at}는 객체여야 합니다.`); return; }
      const s = x as Record<string, unknown>;
      const need = ['name', 'parent', 'offset', 'direction', 'length', 'segments', 'radiusRoot', 'radiusTip'];
      const miss = need.filter((k) => s[k] === undefined);
      if (miss.length) { errors.push(`${at}에 ${miss.join(', ')}가 없습니다.`); return; }
      const allowed = new Set([...need, 'normal', 'droop', 'color', 'motion']);
      for (const k of Object.keys(s)) if (!allowed.has(k)) errors.push(`${at}에 알 수 없는 항목 "${k}"입니다.`);
      if (typeof s.name !== 'string' || typeof s.parent !== 'string') { errors.push(`${at}.name과 parent는 문자열이어야 합니다.`); return; }
      if (!isVec3(s.offset) || !isVec3(s.direction) || (s.normal !== undefined && !isVec3(s.normal))) { errors.push(`${at}.offset·direction·normal은 숫자 3개 배열이어야 합니다(부모 본 기준, m).`); return; }
      if (![s.length, s.segments, s.radiusRoot, s.radiusTip].every(isNum) || (s.droop !== undefined && !isNum(s.droop))) { errors.push(`${at}의 length·segments·radiusRoot·radiusTip·droop은 숫자여야 합니다.`); return; }
      let color: Vec3 = hexToRgb('#8c6ba0');
      if (s.color !== undefined) { if (!isHex(s.color)) { errors.push(`${at}.color는 "#rrggbb" 형식이어야 합니다.`); return; } color = hexToRgb(s.color as string); }
      let motion: MotionRule = { kind: 'none' };
      if (s.motion !== undefined) {
        const m = s.motion as Record<string, unknown>;
        if (m?.kind === 'none') motion = { kind: 'none' };
        else if (m?.kind === 'sway') {
          const st = m.stiffness ?? 0.5, dp = m.damping ?? 0.3, g = m.gravity ?? 1;
          if (![st, dp, g].every(isNum)) { errors.push(`${at}.motion(sway)의 stiffness·damping·gravity는 숫자여야 합니다.`); return; }
          if ((st as number) < 0 || (st as number) > 1 || (dp as number) < 0 || (dp as number) > 1 || (g as number) < 0 || (g as number) > 2) { errors.push(`${at}.motion(sway) 범위: stiffness 0~1, damping 0~1, gravity 0~2입니다.`); return; }
          motion = { kind: 'sway', stiffness: st as number, damping: dp as number, gravity: g as number };
        } else if (m?.kind === 'spin') {
          if (!isNum(m.speed)) { errors.push(`${at}.motion(spin)의 speed(초당 바퀴)는 숫자여야 합니다.`); return; }
          motion = { kind: 'spin', speed: m.speed };
        } else { errors.push(`${at}.motion.kind는 "none", "sway", "spin" 중 하나여야 합니다.`); return; }
      }
      d.plants.push({
        name: s.name, parent: s.parent, offset: s.offset as Vec3, direction: s.direction as Vec3,
        normal: s.normal as Vec3 | undefined, length: s.length as number, segments: s.segments as number,
        radiusRoot: s.radiusRoot as number, radiusTip: s.radiusTip as number, droop: (s.droop as number | undefined) ?? 0, color, motion,
      });
    });
  }
  return { design: errors.length ? null : d, errors, warnings };
}

/** 저장용 JSON(키 순서 고정). 심은 본 색은 "#rrggbb"로 적습니다. */
export function serializeDesign(d: Design): string {
  const out = {
    format: d.format, version: d.version, name: d.name, template: d.template, style: d.style, helpers: d.helpers,
    body: Object.fromEntries((Object.keys(HUMANOID_PARAM_RANGES) as (keyof HumanoidParams)[]).map((k) => [k, round(d.body[k])])),
    palette: { ...d.palette },
    plants: d.plants.map((p) => ({
      name: p.name, parent: p.parent, offset: p.offset.map(round), direction: p.direction.map(round),
      ...(p.normal ? { normal: p.normal.map(round) } : {}),
      length: round(p.length), segments: p.segments, radiusRoot: round(p.radiusRoot), radiusTip: round(p.radiusTip),
      droop: round(p.droop), color: rgbToHex(p.color), motion: p.motion,
    })),
    ...(d.notes ? { notes: d.notes } : {}),
  };
  return JSON.stringify(out, null, 2) + '\n';
}
const round = (x: number) => Math.round(x * 1e5) / 1e5;

/** 에이전트에게 보여 줄 형식 설명 */
export function designSchemaText(): string {
  const ranges = Object.entries(HUMANOID_PARAM_RANGES).map(([k, [lo, hi]]) => `  - ${k}: ${lo} ~ ${hi} (기본 ${DEFAULT_HUMANOID[k as keyof HumanoidParams]})`).join('\n');
  return [
    `# Rigsmith 설계 JSON (format "${DESIGN_FORMAT}", version ${DESIGN_VERSION})`,
    '좌표: +Y 위, +Z 앞, 캐릭터 왼쪽 = +X. 길이 단위 m(벌림만 도). 기준 사람은 키 1.75m입니다.',
    '키 = legLength + torsoLength + neckLength + headHeight. 굵기는 키와 상관없습니다.',
    '',
    '항목',
    '- name: 영문 이름(파일 이름)',
    '- template: "humanoid", helpers: true/false(관절 보조 본)',
    '- style: "clay"(클레이, 기본) | "lowpolyPieces"(도형풍 조각: 부품마다 각진 도형, 본에 100%) | "lowpolyJoined"(도형풍 이은: 한 덩어리를 강하게 줄인 각진 몸)',
    '- body: 아래 값 중 바꿀 것만 적습니다',
    ranges,
    `- palette: skin, shirt, pants, shoes ("#rrggbb", 기본 ${JSON.stringify(DEFAULT_PALETTE)})`,
    `- plants: 심은 본 사슬 배열. 각 항목: name(영문), parent(본 이름), offset(부모 본 머리 기준 부모 로컬 좌표, m), direction(부모 로컬 방향),`,
    `  normal(선택, 심은 자리 표면 바깥 방향), length(m, ${PLANT_LIMITS.length.join('~')}), segments(${PLANT_LIMITS.segments.join('~')}), radiusRoot·radiusTip(m, ${PLANT_LIMITS.radius.join('~')}),`,
    '  droop(0~0.6), color("#rrggbb"), motion({kind:"none"} | {kind:"sway", stiffness, damping, gravity} | {kind:"spin", speed})',
    '  sway: stiffness 0~1(클수록 덜 휨, 기본 0.5), damping 0~1(클수록 빨리 멈춤, 기본 0.3), gravity 0~2(중력 배율, 기본 1). spin: speed는 초당 바퀴(음수면 반대로)',
    '  부모 본 로컬 축: 본 방향이 +Y. 머리(Head)·몸통 본은 바인드 자세에서 월드 축과 같습니다(+Y 위, +Z 앞, +X 캐릭터 왼쪽).',
    '  offset 어림(부모 본 머리 기준, h = headHeight): Head 본 머리는 목 끝(턱 아래). 정수리 (0, h, 0), 뒤통수 (0, 0.6h, -0.45h), 귀 옆 (±0.43h, 0.55h, 0).',
    '  Hips 본 머리는 엉덩이 관절 높이의 몸 가운데. 꼬리뼈 (0, 0.05, -0.1). 뿌리는 저장한 방향(normal 또는 direction)으로 몸 표면에 자동으로 다시 붙으니 대략이면 됩니다.',
    '- 본 이름: Hips, Spine, Chest, Neck, Head, Left/Right + Shoulder, UpperArm, LowerArm, Hand, UpperLeg, LowerLeg, Foot, Toes, 손가락(Thumb/Index/Middle/Ring/Little + Proximal/Intermediate/Distal)',
  ].join('\n');
}

/** 설계 JSON → 몸 만들기(틀 + 심은 본 + 색) */
export function buildFromDesign(d: Design, helpers = d.helpers) {
  return buildHumanoid(d.body, d.plants, helpers, {
    skin: hexToRgb(d.palette.skin), shirt: hexToRgb(d.palette.shirt), pants: hexToRgb(d.palette.pants), shoes: hexToRgb(d.palette.shoes),
  });
}
