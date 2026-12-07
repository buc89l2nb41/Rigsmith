// 설계 JSON: 캐릭터 하나를 다시 만들 수 있는 원본입니다. 같은 설계 JSON이면 같은 메시·웨이트·GLB가 나옵니다.
// 에이전트(MCP)가 쓰는 형식이라, 잘못된 곳은 고칠 수 있는 문장으로 돌려줍니다.
import { type HumanoidParams, humanoidHeight } from './humanoid.ts';
import type { Vec3 } from './math.ts';
import { type Colors, type CreatureBuild, type PartEdit, type Params, SHAPE_SIZE_LEN, TEMPLATE_IDS, type TemplateId } from './creature.ts';
import type { CreatureInput } from './export.ts';
import { type ShapeKind, partExtent } from './parts.ts';
import { type ProfileSpec, profileErrors } from './profile.ts';
import { type PatternKind, patternErrors } from './pattern.ts';
import { MAX_MOTIONS, type MotionSpec, cloneMotion, motionErrors } from './customMotion.ts';
import { createHashLike } from './checks/hash.ts';
import { readStaticGlb } from './glb.ts';
import { computeNormals } from './mesh.ts';
import { TEMPLATES, buildCreature, defaultParams, templateOf } from './templates/index.ts';
import { PLANT_LIMITS, type MotionRule, type PlantSpec } from './planted.ts';
import { STYLES, type Style } from './lowpoly.ts';

export const DESIGN_FORMAT = 'rigsmith.design';
export const DESIGN_VERSION = 1;

/** 몸 색. 키는 틀마다 다릅니다(사람형: skin, shirt, pants, shoes / 비사람형: body, accent). 값은 "#rrggbb" */
export type Palette = Record<string, string>;
export const DEFAULT_PALETTE: Palette = { skin: '#ebc5b1', shirt: '#a2bcdd', pants: '#9599aa', shoes: '#c4a28b' };
export const defaultPalette = (t: TemplateId): Palette => Object.fromEntries(templateOf(t).palette.map((c) => [c.key, c.default]));

export interface Design {
  format: typeof DESIGN_FORMAT;
  version: number;
  name: string;
  /** 틀: humanoid(사람형), chain(사슬), radial(방사형), legs(다리), spineWave(척추 파동), branch(가지) */
  template: TemplateId;
  /** 표면 스타일: "clay"(클레이), "lowpolyPieces"(로우폴리 부품별), "lowpolyJoined"(로우폴리 한 덩어리). 뼈대·웨이트 기준·움직임은 같습니다. */
  style: Style;
  /** 틀 매개변수(길이는 m). 빠진 값은 틀의 기본값으로 채웁니다. 사람형은 기본 사람(키 1.75m) 값입니다. */
  body: Params;
  palette: Palette;
  /** 심은 본 사슬(단위 m). */
  plants: PlantSpec[];
  /** 자유 부품: 틀 부품 바꾸기·빼기, 새 부품 더하기(creature.ts PartEdit) */
  parts: PartEdit[];
  /**
   * style "generated"일 때 겉모습으로 쓸 원본 메시(뼈대 없는 GLB, 정점색). 생성 모델 결과를 다시 뽑아 고정한 파일입니다.
   * file은 작업 폴더 기준 경로, hash는 파일 바이트의 해시(바뀌면 반려), foldFingers는 붙은 네 손가락 웨이트를 손으로 모을지.
   */
  source?: { file: string; hash: string; foldFingers: boolean };
  /** 관절 보조 본을 넣을지(사람형만. GLB는 있음·없음 두 판을 모두 냅니다). */
  helpers: boolean;
  /** 사용자 움직임(customMotion.ts): 틀 움직임 + 본별 사인파 회전으로 만든 클립 */
  motions: MotionSpec[];
  /** 사람이 적는 메모(검사에 쓰지 않음) */
  notes?: string;
}

export function defaultDesign(name = 'Character', template: TemplateId = 'humanoid'): Design {
  return { format: DESIGN_FORMAT, version: DESIGN_VERSION, name, template, style: 'clay', body: defaultParams(templateOf(template)), palette: defaultPalette(template), plants: [], parts: [], helpers: template === 'humanoid', motions: [] };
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
  const known = new Set(['format', 'version', 'name', 'template', 'style', 'body', 'palette', 'plants', 'parts', 'source', 'helpers', 'notes', 'motions']);
  for (const k of Object.keys(o)) if (!known.has(k)) errors.push(`알 수 없는 항목 "${k}"입니다. 쓸 수 있는 항목: ${[...known].join(', ')}`);
  if (o.format !== undefined && o.format !== DESIGN_FORMAT) errors.push(`format은 "${DESIGN_FORMAT}"이어야 합니다.`);
  if (o.version !== undefined && o.version !== DESIGN_VERSION) errors.push(`version은 ${DESIGN_VERSION}이어야 합니다.`);
  if (o.name !== undefined) {
    if (typeof o.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(o.name)) errors.push('name은 영문자로 시작하는 영문·숫자·밑줄 1~40자여야 합니다(파일 이름에 씁니다).');
    else d.name = o.name;
  } else warnings.push('name이 없어 "Character"로 둡니다.');
  if (o.template !== undefined) {
    if (!TEMPLATE_IDS.includes(o.template as TemplateId)) errors.push(`template은 ${TEMPLATE_IDS.map((x) => `"${x}"`).join(', ')} 중 하나여야 합니다.`);
    else { const t = o.template as TemplateId; d.template = t; d.body = defaultParams(templateOf(t)); d.palette = defaultPalette(t); d.helpers = t === 'humanoid'; }
  }
  const tpl = templateOf(d.template);
  if (o.style !== undefined) {
    if (!STYLES.includes(o.style as Style)) errors.push(`style은 ${STYLES.map((x) => `"${x}"`).join(', ')} 중 하나여야 합니다.`);
    else d.style = o.style as Style;
  }
  if (o.helpers !== undefined) {
    if (typeof o.helpers !== 'boolean') errors.push('helpers는 true 또는 false여야 합니다.');
    else d.helpers = d.template === 'humanoid' ? o.helpers : false;
  }
  if (o.notes !== undefined) {
    if (typeof o.notes !== 'string') errors.push('notes는 문자열이어야 합니다.');
    else d.notes = o.notes;
  }
  // 틀 매개변수
  if (o.body !== undefined) {
    if (!o.body || typeof o.body !== 'object' || Array.isArray(o.body)) errors.push('body는 객체여야 합니다.');
    else {
      const b = o.body as Record<string, unknown>;
      const defs = new Map(tpl.params.map((x) => [x.key, x]));
      for (const k of Object.keys(b)) {
        const def = defs.get(k);
        if (!def) { errors.push(`body에 알 수 없는 항목 "${k}"입니다(틀 ${d.template}). 쓸 수 있는 항목: ${[...defs.keys()].join(', ')}`); continue; }
        const v = b[k];
        const unit = def.unit === 'm' ? 'm' : def.unit === 'deg' ? '도' : '';
        if (!isNum(v)) errors.push(`body.${k}는 숫자여야 합니다${unit ? `(단위 ${unit})` : ''}.`);
        else if (v < def.min || v > def.max) errors.push(`body.${k} = ${v}가 범위 ${def.min}~${def.max}${unit} 밖입니다.`);
        else if ((def.unit === 'count' || def.unit === 'flag') && !Number.isInteger(v)) errors.push(`body.${k}는 정수여야 합니다.`);
        else d.body[k] = v;
      }
      if (!errors.length) errors.push(...(tpl.validate?.(d.body) ?? []).map((x) => `[${d.template}] ${x}`));
    }
  }
  // 색
  if (o.palette !== undefined) {
    if (!o.palette || typeof o.palette !== 'object') errors.push('palette는 객체여야 합니다.');
    else {
      const p = o.palette as Record<string, unknown>;
      for (const k of Object.keys(p)) {
        if (!(k in d.palette)) { errors.push(`palette에 알 수 없는 항목 "${k}"입니다(틀 ${d.template}). 쓸 수 있는 항목: ${Object.keys(d.palette).join(', ')}`); continue; }
        if (!isHex(p[k])) errors.push(`palette.${k}는 "#rrggbb" 형식이어야 합니다.`);
        else d.palette[k] = p[k] as string;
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
      const allowed = new Set([...need, 'normal', 'droop', 'color', 'motion', 'width', 'widthTip', 'twist']);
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
      for (const k of ['width', 'widthTip'] as const) if (s[k] !== undefined && !(isNum(s[k]) && (s[k] as number) >= 0.003 && (s[k] as number) <= 0.6)) { errors.push(`${at}.${k}(납작한 반폭)는 0.003~0.6m입니다.`); return; }
      if (s.widthTip !== undefined && s.width === undefined) { errors.push(`${at}.widthTip은 width와 함께 씁니다.`); return; }
      if (s.twist !== undefined && !(isNum(s.twist) && Math.abs(s.twist as number) <= 180)) { errors.push(`${at}.twist는 -180~180도입니다.`); return; }
      d.plants.push({
        name: s.name, parent: s.parent, offset: s.offset as Vec3, direction: s.direction as Vec3,
        normal: s.normal as Vec3 | undefined, length: s.length as number, segments: s.segments as number,
        radiusRoot: s.radiusRoot as number, radiusTip: s.radiusTip as number, droop: (s.droop as number | undefined) ?? 0, color, motion,
        ...(s.width !== undefined ? { width: s.width as number } : {}), ...(s.widthTip !== undefined ? { widthTip: s.widthTip as number } : {}), ...(s.twist !== undefined ? { twist: s.twist as number } : {}),
      });
    });
  }
  // 생성 메시 원본
  if (o.source !== undefined) {
    const sv = o.source as Record<string, unknown>;
    if (!sv || typeof sv !== 'object' || typeof sv.file !== 'string' || typeof sv.hash !== 'string') errors.push('source는 { file: 경로, hash: 해시, foldFingers: true/false } 객체여야 합니다.');
    else d.source = { file: sv.file, hash: sv.hash, foldFingers: sv.foldFingers !== false };
  }
  if (d.style === 'generated') {
    if (d.template !== 'humanoid') errors.push('style "generated"는 지금 template "humanoid"에서만 씁니다.');
    if (!d.source) errors.push('style "generated"에는 source(원본 메시 파일)가 있어야 합니다. npm run import-mesh로 만드세요.');
  }
  // 사용자 움직임
  if (o.motions !== undefined) {
    if (!Array.isArray(o.motions) || o.motions.length > MAX_MOTIONS) errors.push(`motions는 ${MAX_MOTIONS}개 이하 배열입니다.`);
    else {
      const names = new Set<string>();
      o.motions.forEach((m, i) => {
        const me = motionErrors(`motions[${i}]`, m, tpl, d.body);
        if (me.length) { errors.push(...me); return; }
        const ms = m as MotionSpec;
        if (names.has(ms.name)) { errors.push(`motions[${i}].name "${ms.name}"이 겹칩니다.`); return; }
        names.add(ms.name);
        d.motions.push(cloneMotion(ms));
      });
    }
  }
  // 자유 부품
  if (o.parts !== undefined) {
    if (!Array.isArray(o.parts)) errors.push('parts는 배열이어야 합니다.');
    else {
      const ids = new Set<string>();
      o.parts.forEach((x, i) => {
        const at = `parts[${i}]`;
        if (!x || typeof x !== 'object') { errors.push(`${at}는 객체여야 합니다.`); return; }
        const e = x as Record<string, unknown>;
        const allowed = new Set(['id', 'remove', 'bone', 'shape', 'offset', 'rotation', 'size', 'color', 'k', 'band', 'profile', 'pattern', 'mirror', 'facets', 'rows']);
        for (const k of Object.keys(e)) if (!allowed.has(k)) errors.push(`${at}에 알 수 없는 항목 "${k}"입니다. 쓸 수 있는 항목: ${[...allowed].join(', ')}`);
        if (typeof e.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(e.id)) { errors.push(`${at}.id는 영문자로 시작하는 영문·숫자·밑줄이어야 합니다.`); return; }
        if (ids.has(e.id)) { errors.push(`${at}.id "${e.id}"가 겹칩니다.`); return; }
        ids.add(e.id);
        const pe: PartEdit = { id: e.id };
        if (e.remove !== undefined) { if (typeof e.remove !== 'boolean') { errors.push(`${at}.remove는 true/false입니다.`); return; } pe.remove = e.remove; }
        if (e.bone !== undefined) { if (typeof e.bone !== 'string') { errors.push(`${at}.bone은 본 이름(문자열)입니다.`); return; } pe.bone = e.bone; }
        if (e.shape !== undefined) {
          if (!(typeof e.shape === 'string' && e.shape in SHAPE_SIZE_LEN)) { errors.push(`${at}.shape는 ${Object.keys(SHAPE_SIZE_LEN).join(', ')} 중 하나입니다.`); return; }
          pe.shape = e.shape as ShapeKind;
        }
        for (const k of ['offset', 'rotation'] as const) if (e[k] !== undefined) { if (!isVec3(e[k])) { errors.push(`${at}.${k}는 숫자 3개 배열입니다.`); return; } pe[k] = e[k] as Vec3; }
        if (pe.offset && pe.offset.some((v) => Math.abs(v) > 2)) { errors.push(`${at}.offset은 본 머리에서 2m 안이어야 합니다.`); return; }
        if (e.size !== undefined) { if (!Array.isArray(e.size) || !e.size.every(isNum)) { errors.push(`${at}.size는 숫자 배열입니다.`); return; } pe.size = e.size as number[]; }
        if (e.color !== undefined) { if (!isHex(e.color)) { errors.push(`${at}.color는 "#rrggbb"입니다.`); return; } pe.color = hexToRgb(e.color); }
        for (const k of ['k', 'band'] as const) if (e[k] !== undefined) { if (!isNum(e[k]) || (e[k] as number) < 0 || (e[k] as number) > 0.5) { errors.push(`${at}.${k}는 0~0.5m입니다.`); return; } pe[k] = e[k] as number; }
        if (e.profile !== undefined || pe.shape === 'profile') {
          const pr = profileErrors(at, e.profile);
          if (pr.length) { errors.push(...pr); return; }
          if (pe.shape !== 'profile') { errors.push(`${at}: profile은 shape "profile"과 함께 씁니다.`); return; }
          const p = e.profile as ProfileSpec;
          const lines = (p.lines ?? []) as unknown as Record<string, unknown>[];
          const badColor = lines.findIndex((l) => l.color !== undefined && !isHex(l.color));
          if (badColor >= 0) { errors.push(`${at}.profile.lines[${badColor}].color는 "#rrggbb"입니다.`); return; }
          pe.profile = {
            points: p.points.map((q) => [...q] as [number, number, number, number]), ...(p.squareness !== undefined ? { squareness: p.squareness } : {}), ...(p.grooveDepth !== undefined ? { grooveDepth: p.grooveDepth } : {}), ...(p.seam ? { seam: [...p.seam] as [number, number] } : {}), ...(p.rings ? { rings: [...p.rings] } : {}),
            ...(p.curve === 'loft' ? { curve: 'loft' as const } : {}), ...(p.center !== undefined ? { center: p.center } : {}),
            ...(p.lines ? { lines: lines.map((l) => ({ angle: l.angle as number, depth: l.depth as number, ...(l.color !== undefined ? { color: hexToRgb(l.color as string) } : {}) })) } : {}),
          };
        }
        for (const k of ['facets', 'rows'] as const) if (e[k] !== undefined) {
          const [lo, hi] = k === 'facets' ? [3, 64] : [2, 64];
          if (!(Number.isInteger(e[k]) && (e[k] as number) >= lo && (e[k] as number) <= hi)) { errors.push(`${at}.${k}는 ${lo}~${hi} 정수입니다.`); return; }
          pe[k] = e[k] as number;
        }
        if (pe.rows !== undefined && pe.facets === undefined) { errors.push(`${at}.rows는 facets와 함께 씁니다.`); return; }
        if (e.mirror !== undefined) { if (typeof e.mirror !== 'boolean') { errors.push(`${at}.mirror는 true/false입니다.`); return; } if (e.mirror) pe.mirror = true; }
        if (e.pattern !== undefined) {
          const po = e.pattern as Record<string, unknown>;
          if (!po || typeof po !== 'object') { errors.push(`${at}.pattern은 객체입니다.`); return; }
          const pr = patternErrors(at, po, pe.shape);
          if (!isHex(po.color)) pr.push(`${at}.pattern.color는 "#rrggbb"입니다.`);
          if (pr.length) { errors.push(...pr); return; }
          pe.pattern = { kind: po.kind as PatternKind, color: hexToRgb(po.color as string), ...(po.size !== undefined ? { size: po.size as number } : {}), ...(po.count !== undefined ? { count: po.count as number } : {}), ...(po.amount !== undefined ? { amount: po.amount as number } : {}) };
        }
        d.parts.push(pe);
      });
      // 본 이름·크기 맞음은 몸을 만들 때 봅니다(검사기 "틀 규칙"이 이유를 알려 줌).
    }
  }
  return { design: errors.length ? null : d, errors, warnings };
}

/** 저장용 JSON(키 순서 고정). 심은 본 색은 "#rrggbb"로 적습니다. */
export function serializeDesign(d: Design): string {
  const out = {
    format: d.format, version: d.version, name: d.name, template: d.template, style: d.style, helpers: d.helpers,
    body: Object.fromEntries(templateOf(d.template).params.filter((x) => !x.detail || d.body[x.key] !== x.default).map((x) => [x.key, round(d.body[x.key])])),
    palette: { ...d.palette },
    plants: d.plants.map((p) => ({
      name: p.name, parent: p.parent, offset: p.offset.map(round), direction: p.direction.map(round),
      ...(p.normal ? { normal: p.normal.map(round) } : {}),
      length: round(p.length), segments: p.segments, radiusRoot: round(p.radiusRoot), radiusTip: round(p.radiusTip),
      droop: round(p.droop), color: rgbToHex(p.color), motion: p.motion,
      ...(p.width !== undefined ? { width: round(p.width) } : {}), ...(p.widthTip !== undefined ? { widthTip: round(p.widthTip) } : {}), ...(p.twist !== undefined ? { twist: round(p.twist) } : {}),
    })),
    ...(d.parts.length ? { parts: d.parts.map((e) => Object.fromEntries(Object.entries({
      id: e.id, remove: e.remove, bone: e.bone, shape: e.shape, offset: e.offset?.map(round), rotation: e.rotation?.map(round),
      size: e.size?.map(round), color: e.color ? rgbToHex(e.color) : undefined, k: e.k === undefined ? undefined : round(e.k), band: e.band === undefined ? undefined : round(e.band),
      pattern: e.pattern ? Object.fromEntries(Object.entries({ kind: e.pattern.kind, color: rgbToHex(e.pattern.color), size: e.pattern.size === undefined ? undefined : round(e.pattern.size), count: e.pattern.count, amount: e.pattern.amount === undefined ? undefined : round(e.pattern.amount) }).filter(([, v]) => v !== undefined)) : undefined,
      mirror: e.mirror || undefined,
      facets: e.facets, rows: e.rows,
      profile: e.profile ? Object.fromEntries(Object.entries({
        curve: e.profile.curve, points: e.profile.points.map((q) => q.map(round)), squareness: e.profile.squareness === undefined ? undefined : round(e.profile.squareness), center: e.profile.center === undefined ? undefined : round(e.profile.center),
        grooveDepth: e.profile.grooveDepth === undefined ? undefined : round(e.profile.grooveDepth), seam: e.profile.seam?.map(round), rings: e.profile.rings?.map(round),
        lines: e.profile.lines?.map((l) => ({ angle: round(l.angle), depth: round(l.depth), ...(l.color ? { color: rgbToHex(l.color) } : {}) })),
      }).filter(([, v]) => v !== undefined)) : undefined,
    }).filter(([, v]) => v !== undefined))) } : {}),
    ...(d.motions.length ? { motions: d.motions.map((m) => ({
      name: m.name, base: m.base, period: round(m.period), ...(m.reverse ? { reverse: true } : {}),
      keys: m.keys.map((k) => Object.fromEntries(Object.entries({ bone: k.bone, axis: k.axis, bias: k.bias === undefined ? undefined : round(k.bias), amp: k.amp === undefined ? undefined : round(k.amp), freq: k.freq, phase: k.phase === undefined ? undefined : round(k.phase), window: k.window?.map(round), mirror: k.mirror || undefined }).filter(([, v]) => v !== undefined))),
      ...(m.gait ? { gait: roundDeep(m.gait) } : {}), ...(m.feet ? { feet: roundDeep(m.feet) } : {}),
    })) } : {}),
    ...(d.source ? { source: { file: d.source.file, hash: d.source.hash, foldFingers: d.source.foldFingers } } : {}),
    ...(d.notes ? { notes: d.notes } : {}),
  };
  return JSON.stringify(out, null, 2) + '\n';
}
const round = (x: number) => Math.round(x * 1e5) / 1e5;
/** 객체 안의 숫자를 모두 round(키 순서 그대로) */
const roundDeep = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'number' ? round(v) : v))) as T;

/** 에이전트에게 보여 줄 형식 설명 */
export function designSchemaText(): string {
  const unit = (u: string) => (u === 'm' ? 'm' : u === 'deg' ? '도' : u === 'count' ? '개(정수)' : u === 'flag' ? '0 또는 1' : '배율');
  const tpls = Object.values(TEMPLATES).map((t) => [
    `### template "${t.id}" — ${t.label} (예: ${t.examples})`,
    `- 움직임 클립(GLB에 구움): ${t.clips(defaultParams(t)).map((c) => `${c.name}(${c.period}초)`).join(', ')}${t.id === 'chain' ? ' — upright 1이면 Sway·Idle' : ''}`,
    `- palette: ${t.palette.map((c) => `${c.key}(${c.label}, 기본 ${c.default})`).join(', ')}`,
    '- body:',
    ...t.params.filter((x) => !x.detail).map((x) => `  - ${x.key}: ${x.label}. ${x.min} ~ ${x.max} ${unit(x.unit)} (기본 ${x.default})${x.note ? ` — ${x.note}` : ''}`),
    // 세부 값은 번호만 다른 것을 한 줄로 묶습니다(예: pair{N}Length, N = 1..5).
    ...(() => {
      const seen = new Map<string, { x: (typeof t.params)[number]; ns: number[] }>();
      for (const x of t.params.filter((y) => y.detail)) {
        const m = /\d+/.exec(x.key);
        const k = x.key.replace(/\d+/, '{N}');
        if (!seen.has(k)) seen.set(k, { x, ns: [] });
        if (m) seen.get(k)!.ns.push(Number(m[0]));
      }
      if (!seen.size) return [];
      return ['- body 세부 값(적지 않으면 기본값, 바꿀 것만 적음):', ...[...seen.entries()].map(([k, { x, ns }]) => `  - ${k} (N = ${Math.min(...ns)}~${Math.max(...ns)}): ${x.label.replace(/^\d+/, 'N')}. ${x.min} ~ ${x.max} ${unit(x.unit)} (기본 ${x.default})`)];
    })(),
  ].join('\n')).join('\n\n');
  return [
    `# Rigsmith 설계 JSON (format "${DESIGN_FORMAT}", version ${DESIGN_VERSION})`,
    '좌표: +Y 위, +Z 앞, 캐릭터 왼쪽 = +X. 길이 단위 m. 바닥은 y = 0입니다.',
    '',
    '공통 항목',
    '- name: 영문 이름(파일 이름)',
    `- template: ${TEMPLATE_IDS.map((x) => `"${x}"`).join(' | ')} (기본 humanoid). 틀에 따라 body·palette 항목이 다릅니다.`,
    '- style: "clay"(클레이, 기본) | "lowpolyPieces"(로우폴리 부품별: 부품마다 각진 도형, 본에 100%) | "lowpolyJoined"(로우폴리 한 덩어리: 한 덩어리를 강하게 줄인 각진 몸) | "generated"(생성 메시: source의 메시를 겉모습으로, 도형 몸은 웨이트 대리로만. 사람형만)',
    '- source: style "generated"일 때 { file(원본 메시 GLB 경로), hash, foldFingers }. 사진에서 만들 때는 npm run photo-to-design, 생성 GLB가 있으면 npm run import-mesh가 써 줍니다.',
    '- helpers: true/false(관절 보조 본, 사람형만)',
    '- body: 아래 틀별 값 중 바꿀 것만 적습니다',
    '- palette: 틀별 색 키("#rrggbb")',
    `- plants: 심은 본 사슬 배열(어느 틀이든). 각 항목: name(영문), parent(본 이름), offset(부모 본 머리 기준 부모 로컬 좌표, m), direction(부모 로컬 방향),`,
    `  normal(선택, 심은 자리 표면 바깥 방향), length(m, ${PLANT_LIMITS.length.join('~')}), segments(${PLANT_LIMITS.segments.join('~')}), radiusRoot·radiusTip(m, ${PLANT_LIMITS.radius.join('~')}),`,
    '  droop(0~0.6), color("#rrggbb"), motion({kind:"none"} | {kind:"sway", stiffness, damping, gravity} | {kind:"spin", speed})',
    '  sway: stiffness 0~1(클수록 덜 휨, 기본 0.5), damping 0~1(클수록 빨리 멈춤, 기본 0.3), gravity 0~2(중력 배율, 기본 1). spin: speed는 초당 바퀴(음수면 반대로)',
    '  부모 본 로컬 축: 본 방향이 +Y. 뿌리는 저장한 방향(normal 또는 direction)으로 몸 표면에 자동으로 다시 붙으니 대략이면 됩니다.',
    '  납작한 사슬(날개·지느러미·귀·잎): width(뿌리 반폭 m, 0.003~0.6), widthTip(끝 반폭, 기본 width), twist(도, -180~180; 0이면 수평으로 넓음 = 날개, 90이면 세로로 넓음 = 지느러미·귀). 이때 radiusRoot·radiusTip은 두께(반)입니다.',
    '  심은 사슬의 본 이름은 "<name>_1".."<name>_<segments>"이고, 마디 부품 id는 "<name>_<k>_0"입니다(parts로 색·무늬를 바꿀 수 있음).',
    '- parts: 자유 부품 배열. 틀이 놓은 부품을 바꾸거나 빼고, 새 도형을 더합니다. 각 항목: id(영문),',
    '  remove(true면 그 id의 부품을 뺌), bone(붙일 본), shape("capsule" | "ellipsoid" | "roundCone" | "roundBox" | "profile"), offset(본 머리 기준 본 로컬 위치, m),',
    '  rotation(본 로컬 회전, 도, X→Y→Z), size(m: capsule [길이, 반지름], ellipsoid [x, y, z 반지름], roundCone [길이, 아래 반지름, 위 반지름], roundBox [x, y, z 반 크기, 모서리 반경]),',
    '  color("#rrggbb"), k(녹여 붙이는 반경 m, 기본 가장 짧은 크기의 0.3배), band(웨이트 띠 폭 m, 기본 k).',
    '  mirror(true면 왼쪽↔오른쪽 짝 부품을 함께 만듭니다: id·bone의 Left↔Right, L↔R을 바꾸고 offset X·rotation Y·Z를 뒤집음. 눈·뿔·볼처럼 좌우 한 쌍에 씁니다).',
    '  pattern(둘째 색 무늬, 색만 바뀜): {kind, color("#rrggbb"), size, count, amount}. kind "bands"(길이 방향을 가로지르는 띠, size = 띠 간격 m), "stripes"(길이 방향 줄, count 1~24),',
    '    "spots"(점박이, size = 점 간격 m), "groove"(profile 껍질의 홈만 칠함). size 0.003~1m, amount 0~1(둘째 색 몫, 기본 0.5).',
    '    예: 무당벌레 등 {"id":"Shell","pattern":{"kind":"spots","color":"#111111","size":0.03,"amount":0.35}}',
    '  facets(3~64): style "lowpolyPieces"(로우폴리 부품별)에서 이 부품을 고리 facets각으로 이은 매끈한 조각으로 만듭니다(정점 공유, 부드러운 법선). 막대는 고리 6개, 타원체는 위도 고리 facets/2+2개. rows(2~64)는 윤곽 껍질의 고리 줄 수.',
    '  작은 눈·동공: ellipsoid 작게 + k 0.001, band 0.001(옆 부품과 녹지 않고 웨이트도 안 뺏음) + mirror true. 동공은 눈보다 조금 앞에 더 작게 둡니다.',
    '  shape "profile"(윤곽 껍질)은 size 대신 profile을 씁니다: 앞뒤로 폭·높이가 바뀌는 덩어리(딱정벌레 등껍질, 통통한 몸통, 배)를 부품 하나로 만듭니다.',
    '    profile.points: [y, 반폭, 위 높이, 아래 높이] 점 2~8개(m). y는 본이 뻗는 방향 거리(본 시작점 0, 끝점 쪽 +)이고 커지는 순서입니다. 여기서 끝점은 생물의 꼬리가 아닙니다: legs 틀의 Body 본은 뒤에서 앞(+Z)으로 뻗으므로 y가 클수록 머리 쪽입니다. 반폭은 옆(±X), 위 높이는 월드 위쪽, 아래 높이는 아래쪽 두께입니다(세로 본이면 위 = 앞 +Z).',
    '    점 사이는 부드러운 곡선으로 잇고, 양 끝은 잘린 면이므로 끝 점은 반폭·높이를 작게 두면 둥글게 닫힙니다.',
    '    profile.squareness 0~1(0 타원, 1 거의 네모, 기본 0.2), grooveDepth(홈 깊이 m, 0~0.02), seam([시작 y, 끝 y], 위쪽 가운데 세로 홈, 예: 딱지날개 사이), rings(가로 홈 y 자리 2개까지, 예: 앞가슴과 날개 경계).',
    '    profile.curve "loft": 점을 번호 순서로 잇는 곡선(캣멀-롬). y가 줄거나 꺾여도 되고 끝 점 반폭·두께 0(뾰족)도 됩니다(점 16개까지). 클레이 화면은 근사로 그립니다.',
    '    profile.center 0.05~0.95: 단면 가운데 높이(아래 0 ~ 위 1, 기본 0.5). profile.lines: [{angle(도, 0 왼쪽 +X, 90 위, 180 오른쪽), depth(반지름 몫 0~0.3), color}] 세로 홈(로우폴리 부품별 facets에서만 모양·색).',
    '    예: 등껍질 {"id":"Shell","bone":"Body","shape":"profile","offset":[0,0,0.01],"profile":{"points":[[-0.03,0.02,0.02,0.01],[0.02,0.07,0.05,0.02],[0.12,0.075,0.055,0.02],[0.17,0.03,0.02,0.01]],"squareness":0.25,"grooveDepth":0.003,"seam":[-0.02,0.09],"rings":[0.09]}} (legs Body 본: y -0.03~0.09 뒤쪽 딱지날개, 0.09~0.17 앞쪽 앞가슴)',
    '  id가 틀 부품 id와 같으면 적은 항목만 바꿉니다. 틀 부품 id는 "<본 이름>_0"입니다(예: Hips_0, Spine_0, Chest_0, Head_0, LeftUpperArm_0, LeftLowerArm_0, LeftUpperLeg_0).',
    '  본 로컬 축: 본 방향이 +Y입니다. 몸통·머리 본(Hips, Spine, Chest, Neck, Head)은 월드와 같아서 +Y 위, +Z 앞, +X 캐릭터 왼쪽입니다.',
    '  새 부품은 같은 본의 첫 부품(없으면 조상 본의 부품)에 녹아 붙고, 그 본을 따라 움직입니다. 색은 가장 가까운 부품의 색을 따르므로, 겉을 덮는 부품으로 옷 경계·머리카락을 칠할 수 있습니다.',
    '  사람형 offset 어림(부모 본 머리 기준, h = headHeight): Head 본 머리는 목 끝(턱 아래). 정수리 (0, h, 0), 뒤통수 (0, 0.6h, -0.45h), 귀 옆 (±0.43h, 0.55h, 0). Hips 꼬리뼈 (0, 0.05, -0.1).',
    '- motions: 사용자 움직임 배열(6개까지). GLB 클립과 화면 움직임 버튼이 됩니다. 각 항목: name(영문 대문자로 시작), base(바탕 움직임: 틀의 움직임 이름, 예 "still", "walk", "idle"),',
    '  period(주기 초, 0.2~10), reverse(true면 바탕 움직임을 거꾸로, chain·radial은 안 됨), keys(24개까지).',
    '  key: {bone(본 이름 또는 "root"), axis("x"|"y"|"z", 본 로컬 축), bias(늘 더하는 각 도), amp(흔드는 폭 도), freq(주기 안 횟수 1~32 정수), phase(0~1), mirror(true면 짝 본도 거울처럼 같이), window([시작, 끝] 주기 몫: 그 구간에서만 켜짐)}. root는 bias·amp가 m(-1~1)입니다.',
    '  이름이 틀 클립(Walk, Idle)과 같으면 그 클립을 바꿉니다.',
    '  legs 틀 IK 걸음: gait {stance(디딤 몫, 기본 0.6), slide(디딤 동안 발 옮김 [x,y,z] m, 앞으로 걸으면 [0,0,-보폭]), lift(들 때 [0,높이,0])}를 주면 base 대신 이 걸음을 쓰고, 몸통·머리 key는 IK 전에 걸려 발이 땅에 남습니다. gait를 쓰는 동작에는 reverse를 쓰지 않고, 뒷걸음은 slide z를 +로 줍니다.',
    '  feet: [{pair(쌍 번호), at(발끝 [x,y,z] 왼쪽 기준), atHipZ(true면 z를 엉덩이에서 잼), slide, lift, ankle(끝 마디 방향), pole(무릎 쪽), window, stroke{axis, amp m, freq, antiphase}}] 쌍마다 발끝 목표(공 위로 뒷발 올리기 등).',
    '  예: 공 밀기 {"name":"Push","base":"walk","period":0.8,"reverse":true,"keys":[{"bone":"Head","axis":"x","bias":25}]}, 날갯짓 {"name":"Fly","base":"still","period":0.3,"keys":[{"bone":"WingL_1","axis":"z","amp":35,"mirror":true}]}',
    '',
    '## 틀별 body',
    '사람형 본 이름: Hips, Spine, Chest, Neck, Head, Left/Right + Shoulder, UpperArm, LowerArm, Hand, UpperLeg, LowerLeg, Foot, Toes, 손가락(Thumb/Index/Middle/Ring/Little + Proximal/Intermediate/Distal).',
    '키 = legLength + torsoLength + neckLength + headHeight. 굵기는 키와 상관없습니다.',
    '비사람형 본 이름: chain(Head, Seg_1..), radial(Body, Mantle, Arm{i}_{k}), legs(Body, Head, Abdomen, Leg{L|R}{쌍}_{마디}), spineWave(Head, Spine_1.., TailFin, FinL, FinR), branch(Trunk, B1, B1_2, B1_2_3 …)',
    '',
    tpls,
  ].join('\n');
}

/** 설계 palette → 선형 rgb 색 */
export function colorsOf(d: Design): Colors {
  return Object.fromEntries(Object.entries(d.palette).map(([k, v]) => [k, hexToRgb(v)]));
}

/** 설계 JSON → 몸 만들기(틀 + 심은 본 + 색) */
export function buildFromDesign(d: Design, helpers = d.helpers): CreatureBuild {
  return buildCreature(d.template, d.body, d.plants, colorsOf(d), helpers, d.parts);
}

// 원본 메시 파일 읽기: 실행 환경이 정해 줍니다(Node 명령줄은 파일, 브라우저는 불러온 바이트).
let sourceLoader: ((file: string) => Uint8Array) | null = null;
export function setSourceLoader(f: ((file: string) => Uint8Array) | null) { sourceLoader = f; }

/** 원본 메시를 읽고 해시를 확인합니다. 문제가 있으면 고칠 문장을 던집니다. */
export function loadSource(d: Design) {
  if (!d.source) throw new Error('source가 없습니다.');
  if (!sourceLoader) throw new Error('원본 메시 파일을 읽을 수 없는 환경입니다.');
  let bytes: Uint8Array;
  try { bytes = sourceLoader(d.source.file); } catch { throw new Error(`원본 메시 파일 ${d.source.file}을 찾지 못했습니다.`); }
  const hash = createHashLike(bytes);
  if (hash !== d.source.hash) throw new Error(`원본 메시 파일 ${d.source.file}의 해시(${hash})가 설계에 적힌 값(${d.source.hash})과 다릅니다. 파일이 바뀌었습니다.`);
  const s = readStaticGlb(bytes);
  return { mesh: { positions: s.positions, indices: s.indices, normals: computeNormals(s.positions, s.indices) }, colors: s.colors, foldFingers: d.source.foldFingers, extras: s.extras };
}

/** 내보내기 입력(exportCreature) */
export function designInput(d: Design): CreatureInput {
  return { template: d.template, params: d.body, plants: d.plants, colors: colorsOf(d), style: d.style, parts: d.parts, motions: d.motions, source: d.style === 'generated' ? loadSource(d) : undefined };
}

/** 바닥 위 높이(m). 사람형은 키, 비사람형은 부품이 닿는 가장 높은 곳 */
export function designHeight(d: Design, b?: CreatureBuild): number {
  if (d.template === 'humanoid') return humanoidHeight(d.body as unknown as HumanoidParams);
  const parts = (b ?? buildFromDesign(d)).parts;
  let top = 0;
  for (const p of parts) top = Math.max(top, p.position[1] + partExtent(p));
  return top;
}

/** 그림 카메라: 몸 높이·가로 반경에 맞춘 거리와 바라보는 점 */
export function designFraming(d: Design): { distance: number; target: Vec3; height: number } {
  const b = buildFromDesign(d);
  const h = designHeight(d, b);
  const r = designRadius(d, b);
  const size = Math.max(h, 1.3 * r);
  return { distance: Math.max(0.7, size * 1.9), target: [0, Math.min(h * 0.52, size * 0.45), 0], height: h };
}

/** 몸이 차지하는 가로 반경(m, 원점 기준). 그림 카메라 거리에 씁니다. */
export function designRadius(d: Design, b?: CreatureBuild): number {
  const parts = (b ?? buildFromDesign(d)).parts;
  let r = 0;
  for (const p of parts) r = Math.max(r, Math.hypot(p.position[0], p.position[2]) + partExtent(p) * 0.5);
  return r;
}
