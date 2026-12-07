// 윤곽 껍질(profile): 길이 방향(+Y)을 따라 단면을 이어 붙인 도형. 딱정벌레 등껍질, 몸통, 배처럼
// 앞뒤로 폭·높이가 바뀌는 덩어리를 부품 하나로 만듭니다.
//  - 조절점마다 [y, 반폭, 위 높이, 아래 높이]를 적습니다. 사이는 부드러운 곡선(3차 에르미트)으로 잇습니다.
//  - 단면은 초타원(|x/w|^n + |z/h|^n = 1)입니다. 각짐(squareness) 0이면 타원(n = 2), 1이면 거의 네모(n = 8)입니다.
//  - 홈: 가운데 줄(seam, 위쪽 x = 0을 따라 y 구간)과 가로 홈(rings, y 자리) 두 개까지를 얕게 팝니다.
//  - curve "loft": 조절점을 점 번호를 따라 잇는 곡선(캣멀-롬)으로 봅니다. y가 앞뒤로 꺾여도 되고 반폭 0(뾰족한 끝)도 됩니다.
//    로우폴리 부품별(facets)은 이 곡선을 그대로 고리로 잇고, SDF(클레이·화면)는 y 순서로 다시 뽑은 근사를 씁니다.
//  - center: 단면 가운데 높이(아래 0 ~ 위 1, 기본 0.5). 0.5가 아니면 위·아래 반쪽 높이가 달라집니다.
//  - lines: 단면 각도마다 길이 방향 세로 홈(로우폴리 부품별에서만 모양·색이 들어감)
// 로컬 축: +Y 길이, +X 폭, +Z 위. 본에 붙일 때 +Z가 월드 위(세로 본이면 앞 +Z)를 보도록 놓습니다(skeleton.ts placeParts).
// 셰이더(src/render/shader.ts sdProfile)와 같은 식입니다.
import { type Quat, type Vec3, clamp, quatAxisAngle, quatFromYTo, quatMul, quatRotate, v3 } from './math.ts';

/** 설계 JSON의 profile 값 */
export interface ProfileSpec {
  /** 조절점 [y, 반폭, 위 높이, 아래 높이](m). y는 커지는 순서, 2~8개 */
  points: [number, number, number, number][];
  /** 각짐 0~1 (기본 0.2) */
  squareness?: number;
  /** 홈 깊이(m, 기본 0 = 홈 없음) */
  grooveDepth?: number;
  /** 가운데 줄 홈의 y 구간 [시작, 끝] */
  seam?: [number, number];
  /** 가로 홈의 y 자리(2개까지) */
  rings?: number[];
  /** "y"(기본, y의 함수) | "loft"(점 번호를 따라 잇는 곡선) */
  curve?: 'y' | 'loft';
  /** 단면 가운데 높이 0.05~0.95(기본 0.5) */
  center?: number;
  /** 세로 홈: angle(도, 0 = 왼쪽 +X, 90 = 위, 180 = 오른쪽), depth(반지름 몫 0~0.3), color(없으면 부품 색 × 0.72) */
  lines?: ProfileLine[];
}

export interface ProfileLine { angle: number; depth: number; color?: Vec3 }
export const PROFILE_MAX_LINES = 16;

export const PROFILE_HEAD = 7;
export const PROFILE_MAX_POINTS = 8;
/** loft 곡선은 SDF에 다시 뽑은 8점만 들어가므로 원래 점은 더 많아도 됩니다. */
export const PROFILE_MAX_LOFT_POINTS = 16;
/** 홈이 없을 때 쓰는 먼 자리 */
const NONE = 1000;

/** 내부 size 배열: [각짐, 홈 깊이, 줄 시작, 줄 끝, 가로 홈 1, 가로 홈 2, 가운데 높이, (y, w, t, b) × 점 수] */
export function profileToSize(p: ProfileSpec): number[] {
  const seam = p.seam ?? [NONE, NONE];
  const rings = [...(p.rings ?? []), NONE, NONE].slice(0, 2);
  const pts = p.curve === 'loft' ? loftToYPoints(p.points) : p.points;
  return [p.squareness ?? 0.2, p.grooveDepth ?? 0, seam[0], seam[1], rings[0], rings[1], clamp(p.center ?? 0.5, 0.05, 0.95), ...pts.flat()];
}

/** 점 번호를 따라 잇는 곡선(균일 캣멀-롬, 끝은 끝 점을 한 번 더 씀). t = 0~1 */
export function loftSample(points: number[][], t: number): number[] {
  const n = points.length;
  const x = t * (n - 1), i = Math.min(n - 2, Math.floor(x)), f = x - i;
  const [a, b, c, d] = [-1, 0, 1, 2].map((o) => points[Math.max(0, Math.min(n - 1, i + o))]);
  return b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f ** 3));
}

/** loft 곡선을 SDF용 y 함수 점(8개까지)으로 다시 뽑습니다. 끝 근처를 촘촘히 뽑고, y 순서로 줄 세워 너무 가까운 점은 뺍니다. */
function loftToYPoints(points: [number, number, number, number][]): [number, number, number, number][] {
  const ts = [0, 0.04, 0.15, 0.35, 0.65, 0.85, 0.96, 1];
  const raw = ts.map((t) => loftSample(points, t));
  raw.sort((a, b) => a[0] - b[0]);
  const out: [number, number, number, number][] = [];
  for (const q of raw) {
    if (out.length && q[0] < out[out.length - 1][0] + 0.002) continue;
    let t = q[2], b = q[3];
    if (t + b < 0.004) { const m = (t - b) / 2; t = m + 0.002; b = -m + 0.002; }
    out.push([q[0], Math.max(0.002, q[1]), t, b]);
  }
  if (out.length < 2) out.push([out[0][0] + 0.002, out[0][1], out[0][2], out[0][3]]);
  return out;
}

export function sizeToProfile(s: number[]): ProfileSpec {
  const points: [number, number, number, number][] = [];
  for (let i = PROFILE_HEAD; i + 3 < s.length; i += 4) points.push([s[i], s[i + 1], s[i + 2], s[i + 3]]);
  const out: ProfileSpec = { points, squareness: s[0] };
  if (s[6] !== 0.5) out.center = s[6];
  if (s[1] > 0) out.grooveDepth = s[1];
  if (s[2] < NONE) out.seam = [s[2], s[3]];
  const rings = [s[4], s[5]].filter((x) => x < NONE);
  if (rings.length) out.rings = rings;
  return out;
}

export const profilePointCount = (s: number[]) => Math.floor((s.length - PROFILE_HEAD) / 4);

/** 설계 값이 맞는지(고칠 문장 목록) */
export function profileErrors(at: string, p: unknown): string[] {
  const e: string[] = [];
  if (!p || typeof p !== 'object') return [`${at}.profile이 필요합니다(shape "profile").`];
  const o = p as Record<string, unknown>;
  const pts = o.points;
  const loft = o.curve === 'loft';
  if (o.curve !== undefined && o.curve !== 'y' && !loft) e.push(`${at}.profile.curve는 "y" 또는 "loft"입니다.`);
  const maxPts = loft ? PROFILE_MAX_LOFT_POINTS : PROFILE_MAX_POINTS;
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > maxPts) return [`${at}.profile.points는 [y, 반폭, 위, 아래] 점 2~${maxPts}개입니다.`];
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i];
    if (!Array.isArray(q) || q.length !== 4 || q.some((x) => typeof x !== 'number' || !Number.isFinite(x))) { e.push(`${at}.profile.points[${i}]는 숫자 4개 [y, 반폭, 위, 아래]입니다.`); continue; }
    if (Math.abs(q[0]) > 2) e.push(`${at}.profile.points[${i}]의 y는 -2~2m입니다.`);
    if (!(q[1] >= (loft ? 0 : 0.002) && q[1] <= 1)) e.push(`${at}.profile.points[${i}]의 반폭은 ${loft ? 0 : 0.002}~1m입니다.`);
    if (!(q[2] >= -1 && q[2] <= 1 && q[3] >= -1 && q[3] <= 1)) e.push(`${at}.profile.points[${i}]의 위·아래 높이는 -1~1m입니다.`);
    else if (!(q[2] + q[3] >= (loft ? 0 : 0.004))) e.push(`${at}.profile.points[${i}]: 위 높이 + 아래 높이(두께)는 ${loft ? 0 : 0.004}m 이상이어야 합니다.`);
    if (!loft && i > 0 && Array.isArray(pts[i - 1]) && !(q[0] > (pts[i - 1] as number[])[0] + 0.002)) e.push(`${at}.profile.points의 y는 앞 점보다 0.002m 이상 커야 합니다(점 번호를 따라 잇으려면 curve "loft").`);
  }
  const sq = o.squareness;
  if (sq !== undefined && !(typeof sq === 'number' && sq >= 0 && sq <= 1)) e.push(`${at}.profile.squareness는 0~1입니다.`);
  const gd = o.grooveDepth;
  if (gd !== undefined && !(typeof gd === 'number' && gd >= 0 && gd <= 0.02)) e.push(`${at}.profile.grooveDepth는 0~0.02m입니다.`);
  if (o.seam !== undefined && !(Array.isArray(o.seam) && o.seam.length === 2 && o.seam.every((x) => typeof x === 'number' && Math.abs(x) <= 2) && o.seam[0] < o.seam[1])) e.push(`${at}.profile.seam은 [시작 y, 끝 y]이고 시작 < 끝입니다.`);
  if (o.rings !== undefined && !(Array.isArray(o.rings) && o.rings.length <= 2 && o.rings.every((x) => typeof x === 'number' && Math.abs(x) <= 2))) e.push(`${at}.profile.rings는 y 자리 2개까지입니다.`);
  if (o.center !== undefined && !(typeof o.center === 'number' && o.center >= 0.05 && o.center <= 0.95)) e.push(`${at}.profile.center는 0.05~0.95입니다.`);
  if (o.lines !== undefined) {
    if (!Array.isArray(o.lines) || o.lines.length > PROFILE_MAX_LINES) e.push(`${at}.profile.lines는 ${PROFILE_MAX_LINES}개 이하 배열입니다.`);
    else o.lines.forEach((l, i) => {
      const L = l as Record<string, unknown>;
      if (!L || typeof L !== 'object') { e.push(`${at}.profile.lines[${i}]는 {angle, depth, color}입니다.`); return; }
      for (const k of Object.keys(L)) if (!['angle', 'depth', 'color'].includes(k)) e.push(`${at}.profile.lines[${i}]에 알 수 없는 항목 "${k}"입니다.`);
      if (!(typeof L.angle === 'number' && L.angle >= -360 && L.angle <= 360)) e.push(`${at}.profile.lines[${i}].angle은 -360~360도입니다.`);
      if (!(typeof L.depth === 'number' && L.depth >= 0 && L.depth <= 0.3)) e.push(`${at}.profile.lines[${i}].depth는 0~0.3(반지름 몫)입니다.`);
    });
  }
  return e;
}

/** 단면 값 [반폭, 위, 아래]와 y 기울기 */
export interface Section { w: number; t: number; b: number; slope: number }

/** y 자리의 단면(조절점 사이는 3차 에르미트, 끝 밖은 끝 값). */
export function profileSection(s: number[], y: number): Section {
  const n = profilePointCount(s);
  const P = (i: number, c: number) => s[PROFILE_HEAD + i * 4 + c];
  let i = 0;
  while (i < n - 2 && y > P(i + 1, 0)) i++;
  const y0 = P(i, 0), y1 = P(i + 1, 0);
  const h = y1 - y0;
  const u = clamp((y - y0) / h, 0, 1);
  // 기울기: 이웃 점을 잇는 차분(끝은 한쪽 차분)
  const slopeAt = (j: number, c: number) => {
    const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1);
    return (P(b, c) - P(a, c)) / (P(b, 0) - P(a, 0));
  };
  const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
  const d00 = 6 * u ** 2 - 6 * u, d10 = 3 * u ** 2 - 4 * u + 1, d01 = -6 * u ** 2 + 6 * u, d11 = 3 * u ** 2 - 2 * u;
  const val: number[] = [], der: number[] = [];
  for (const c of [1, 2, 3]) {
    const m0 = slopeAt(i, c) * h, m1 = slopeAt(i + 1, c) * h;
    val.push(h00 * P(i, c) + h10 * m0 + h01 * P(i + 1, c) + h11 * m1);
    der.push((d00 * P(i, c) + d10 * m0 + d01 * P(i + 1, c) + d11 * m1) / h);
  }
  const w = Math.max(0.001, val[0]);
  let t = val[1], b = val[2];
  if (t + b < 0.002) { const m = (t - b) / 2; t = m + 0.001; b = -m + 0.001; }
  // 위·아래 높이가 바뀌는 만큼 단면이 비스듬해지므로 큰 쪽 기울기를 씁니다.
  return { w, t, b, slope: Math.max(Math.abs(der[0]), Math.abs(der[1]), Math.abs(der[2])) };
}

/** 로컬 점 q에서의 거리(음수 = 안). 레이마칭에 쓸 수 있게 기울기로 나눠 1-립시츠에 가깝게 맞춥니다. */
export function sdProfile(q: Vec3, s: number[]): number {
  const n = profilePointCount(s);
  const yA = s[PROFILE_HEAD], yB = s[PROFILE_HEAD + (n - 1) * 4];
  const yc = clamp(q[1], yA, yB);
  const sec = profileSection(s, yc);
  const ex = 2 + 6 * clamp(s[0], 0, 1);
  // 단면 가운데(zc)에서 위·아래 반쪽 높이가 다를 수 있습니다(center ≠ 0.5).
  const zc = -sec.b + s[6] * (sec.t + sec.b);
  const hh = q[2] > zc ? sec.t - zc : zc + sec.b;
  const u = Math.abs(q[0]) / sec.w, v = Math.abs(q[2] - zc) / hh;
  const r = (u ** ex + v ** ex) ** (1 / ex);
  // 안쪽은 (r - 1) × 짧은 반지름(연속이고 기울기 1 이하), 바깥은 (r - 1) / |∇r|(타원체 SDF와 같은 1차 근사)
  let d2: number;
  if (r <= 1) d2 = (r - 1) * Math.min(sec.w, sec.t - zc, zc + sec.b);
  else {
    const gu = (u / r) ** (ex - 1) / sec.w, gv = (v / r) ** (ex - 1) / hh;
    d2 = (0.9 * (r - 1)) / Math.max(Math.hypot(gu, gv), 1e-9); // 0.9: 단면이 빨리 바뀌는 끝에서 거리를 넘겨 재지 않게(측정 최대 1.09배)
  }
  d2 /= Math.sqrt(1 + sec.slope * sec.slope);
  const dy = Math.max(yA - q[1], q[1] - yB);
  let d = d2 > 0 && dy > 0 ? Math.hypot(d2, dy) : Math.max(d2, dy);
  // 홈: 표면 가까이에서만 얕게 팝니다(폭 = 깊이의 4배).
  const depth = s[1];
  if (depth > 0 && Math.abs(d) < depth * 6) {
    const wid = depth * 4;
    let g = 0;
    if (q[1] >= s[2] && q[1] <= s[3] && q[2] > zc) g = Math.max(g, 1 - (q[0] / wid) ** 2);
    for (const ry of [s[4], s[5]]) g = Math.max(g, 1 - ((q[1] - ry) / wid) ** 2);
    if (g > 0) d += depth * g * (1 - Math.abs(d) / (depth * 6)); // 멀어지면 0으로 이어지게
  }
  return d;
}

/** 홈 자리 몫(0~1): 색 무늬 "groove"가 씁니다. 홈 깊이가 0이면 폭 3mm로 칠만 합니다. */
export function profileGroove(q: Vec3, s: number[]): number {
  const n = profilePointCount(s);
  const yc = clamp(q[1], s[PROFILE_HEAD], s[PROFILE_HEAD + (n - 1) * 4]);
  const sec = profileSection(s, yc);
  const zc = -sec.b + s[6] * (sec.t + sec.b);
  const wid = Math.max(s[1] * 4, 0.003);
  let g = 0;
  if (q[1] >= s[2] && q[1] <= s[3] && q[2] > zc) g = Math.max(g, 1 - (q[0] / wid) ** 2);
  for (const ry of [s[4], s[5]]) g = Math.max(g, 1 - ((q[1] - ry) / wid) ** 2);
  return g;
}

/** 감싸는 구(로컬 중심, 반지름) */
export function profileLocalBound(s: number[]): { center: Vec3; radius: number } {
  const n = profilePointCount(s);
  let lo: Vec3 = [1e9, 1e9, 1e9], hi: Vec3 = [-1e9, -1e9, -1e9];
  // 곡선이 조절점 사이에서 조금 부풀 수 있어 촘촘히 훑습니다.
  const yA = s[PROFILE_HEAD], yB = s[PROFILE_HEAD + (n - 1) * 4];
  for (let k = 0; k <= 32; k++) {
    const y = yA + ((yB - yA) * k) / 32;
    const c = profileSection(s, y);
    lo = [Math.min(lo[0], -c.w), Math.min(lo[1], y), Math.min(lo[2], -c.b)];
    hi = [Math.max(hi[0], c.w), Math.max(hi[1], y), Math.max(hi[2], c.t)];
  }
  const center = v3.scale(v3.add(lo, hi), 0.5);
  return { center, radius: v3.len(v3.sub(hi, center)) * 1.02 };
}

/** 가장 얇은 곳(반폭·반두께 중 작은 값) */
export function profileMinThickness(s: number[]): number {
  let m = Infinity;
  for (let i = 0; i < profilePointCount(s); i++) {
    const o = PROFILE_HEAD + i * 4;
    m = Math.min(m, s[o + 1], (s[o + 2] + s[o + 3]) / 2);
  }
  return m;
}

/** 대략 부피(단면 넓이 × 길이, 단면은 초타원 넓이를 타원~네모 사이로 어림) */
export function profileVolume(s: number[]): number {
  const n = profilePointCount(s);
  const yA = s[PROFILE_HEAD], yB = s[PROFILE_HEAD + (n - 1) * 4];
  const fill = Math.PI / 4 + (1 - Math.PI / 4) * clamp(s[0], 0, 1) * 0.8;
  let v = 0;
  for (let k = 0; k < 32; k++) {
    const c = profileSection(s, yA + ((yB - yA) * (k + 0.5)) / 32);
    v += 4 * c.w * ((c.t + c.b) / 2) * fill * ((yB - yA) / 32);
  }
  return v;
}

/** 단면 둘레 점(로컬). a = 0이면 +X, π/2이면 위(+Z) */
export function profileRimPoint(s: number[], y: number, a: number): Vec3 {
  const c = profileSection(s, y);
  const ex = 2 + 6 * clamp(s[0], 0, 1);
  const ca = Math.cos(a), sa = Math.sin(a);
  const x = c.w * Math.sign(ca) * Math.abs(ca) ** (2 / ex);
  const zc = -c.b + s[6] * (c.t + c.b);
  const hh = sa > 0 ? c.t - zc : zc + c.b;
  return [x, y, zc + hh * Math.sign(sa) * Math.abs(sa) ** (2 / ex)];
}

/** 본 방향을 +Y로, 월드 위(세로 본이면 앞 +Z)를 +Z로 두는 회전 */
export function profileFrame(boneDir: Vec3): Quat {
  const dir = v3.norm(boneDir);
  const q1 = quatFromYTo(dir);
  let up: Vec3 = [0, 1, 0];
  if (Math.abs(v3.dot(up, dir)) > 0.9) up = [0, 0, 1];
  const target = v3.norm(v3.sub(up, v3.scale(dir, v3.dot(up, dir))));
  const z1 = quatRotate(q1, [0, 0, 1]);
  const ang = Math.atan2(v3.dot(v3.cross(z1, target), dir), v3.dot(z1, target));
  return quatMul(quatAxisAngle(dir, ang), q1);
}
