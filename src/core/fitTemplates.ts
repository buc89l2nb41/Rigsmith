// 바깥에서 만든 메시(생성 GLB)에 틀 뼈대를 맞춥니다. 사람형은 generated.ts fitHumanoid, 나머지 다섯 틀은 여기서 맞춥니다.
//  순서: 방향 맞추기(긴 쪽을 앞뒤 Z로, 앞뒤 고르기) → 크기 맞추고 다시 뽑기(solidify) → 틀마다 메시를 재어 매개변수 정하기
//        → 필요하면 메시를 틀 기준 자리로 옮기거나(물고기 높이) 돌리기(문어 팔 각도).
//  - 다리(legs): 바닥에 닿은 점을 묶어 발을 찾고, 몸 가운데 줄로 몸통 축·굵기를, 다리마다 가장 높은 점으로 무릎을 잽니다.
//    본 자리는 직접 자리(legRig = 1) 값으로 적습니다. 발이 몸 아래에 있으면 선 다리(네발 걷기), 아니면 벌린 다리입니다.
//  - 방사형(radial): 바깥쪽 점의 각도 분포에서 팔 수와 팔 각도를 찾고, 메시를 돌려 틀의 팔 각도에 맞춥니다.
//  - 척추 파동(spineWave)·사슬(chain): 앞뒤 단면을 잘라 길이·높이·폭·가늘어짐을 잽니다.
//  - 가지(branch): 줄기 굵기와 키를 맞춥니다(가지 방향은 맞추지 않습니다).
import type { Colors, Params, TemplateDef, TemplateId } from './creature.ts';
import { computeNormals, type Mesh } from './mesh.ts';
import { prepareParts } from './parts.ts';
import { surfacePoints } from './sample.ts';
import { lineageTable, prepareWeights, weightsAt } from './weights.ts';
import type { Vec3 } from './math.ts';
import { buildCreature, templateOf } from './templates/index.ts';

export type Facing = 'auto' | 0 | 90 | 180 | 270;

/** 세로축(Y) 둘레로 돌립니다. deg = 90이면 +X가 +Z로 갑니다. */
export function rotateY(pos: Float32Array, deg: number): Float32Array {
  if (!deg) return pos;
  const a = (-deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const o = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], z = pos[i + 2];
    o[i] = x * c + z * s; o[i + 1] = pos[i + 1]; o[i + 2] = -x * s + z * c;
  }
  return o;
}

function bounds(P: Float32Array) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], P[i + a]); hi[a] = Math.max(hi[a], P[i + a]); }
  return { lo, hi, ext: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] };
}

/** 몸이 앞뒤로 긴 틀인지(긴 쪽을 Z로 돌림) */
const lengthwise = (t: TemplateId, p: Params) => t === 'legs' || t === 'spineWave' || (t === 'chain' && (p.upright ?? 0) < 0.5);

/**
 * 가져오기 전 방향: 'auto'면 앞뒤로 긴 틀에서 긴 가로축을 Z로 돌리고, 물고기·뱀은 굵은 끝을 앞(+Z)으로 둡니다.
 * 숫자면 그만큼 Y축으로 돌립니다(사용자가 고른 방향).
 */
export function facingDegrees(pos: Float32Array, t: TemplateId, p: Params, facing: Facing): number {
  if (facing !== 'auto') return facing;
  if (!lengthwise(t, p)) return 0;
  const b = bounds(pos);
  // 다리 틀은 다리 폭이 몸 길이보다 넓을 수 있어, 위쪽 절반(몸통)만으로 긴 쪽을 봅니다.
  let ex = b.ext[0], ez = b.ext[2];
  if (t === 'legs') {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    const yCut = b.lo[1] + 0.55 * b.ext[1];
    for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] > yCut) { x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i]); z0 = Math.min(z0, pos[i + 2]); z1 = Math.max(z1, pos[i + 2]); }
    if (x1 > x0) { ex = x1 - x0; ez = z1 - z0; }
  }
  let deg = ex > ez * 1.15 ? 90 : 0;
  if (t === 'spineWave' || t === 'chain') {
    const q = rotateY(pos, deg);
    const bb = bounds(q);
    const span = bb.ext[2];
    // 앞뒤 15% 단면의 폭: 머리 쪽이 굵고 꼬리 쪽이 가늡니다(꼬리지느러미는 얇음).
    let wf = 0, wb = 0;
    for (let i = 0; i < q.length; i += 3) {
      const u = (q[i + 2] - bb.lo[2]) / span;
      if (u > 0.85) wf = Math.max(wf, Math.abs(q[i]));
      if (u < 0.15) wb = Math.max(wb, Math.abs(q[i]));
    }
    if (wb > wf * 1.1) deg += 180;
  }
  return deg % 360;
}

/** 틀 기본 몸(지금 값)의 가장 긴 쪽(m). 크기를 주지 않으면 메시를 이 길이로 맞춥니다. */
export function proxyExtent(t: TemplateId, p: Params, colors: Colors): number {
  const b = buildCreature(t, p, [], colors, false);
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const x of b.skeleton.bones) for (const q of [x.head, x.tail]) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1.1;
}

export function clampParams(t: TemplateDef, p: Params): Params {
  const o: Params = { ...p };
  for (const d of t.params) if (o[d.key] !== undefined) {
    let v = Math.min(d.max, Math.max(d.min, o[d.key]));
    if (d.unit === 'count' || d.unit === 'flag') v = Math.round(v);
    else v = Math.round(v / d.step) * d.step;
    o[d.key] = +v.toFixed(6);
  }
  return o;
}

const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const pct = (a: number[], q: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };

export interface TemplateFit { params: Params; /** 메시를 옮긴 양(m)과 돌린 각(도) */ move: [number, number, number]; turnDeg: number; report: string[] }

/** 다시 뽑은 메시(바닥 y = 0, 가로 가운데 원점, 앞 +Z)에 틀을 맞춥니다. 메시 정점은 여기서 옮기고 돌립니다. */
export function fitTemplate(mesh: Mesh, t: TemplateId, base: Params, colors: Colors): TemplateFit {
  const tpl = templateOf(t);
  let r: TemplateFit;
  if (t === 'legs') r = fitLegs(mesh, base);
  else if (t === 'radial') r = fitRadial(mesh, base);
  else if (t === 'spineWave') r = fitSpineWave(mesh, base);
  else if (t === 'chain') r = fitChain(mesh, base);
  else if (t === 'branch') r = fitBranch(mesh, base, colors);
  else throw new Error(`틀 ${t}은 여기서 맞추지 않습니다.`);
  r.params = clampParams(tpl, r.params);
  // 메시 옮기기·돌리기
  if (r.turnDeg || r.move.some((x) => x)) {
    const P = rotateY(mesh.positions, r.turnDeg);
    for (let i = 0; i < P.length; i += 3) { P[i] += r.move[0]; P[i + 1] += r.move[1]; P[i + 2] += r.move[2]; }
    mesh.positions = P;
    mesh.normals = computeNormals(P, mesh.indices);
  }
  return r;
}

// ───────────── 다리 ─────────────

interface Foot { x: number; z: number; r: number; n: number }

/** 바닥 가까운 점을 가로 격자로 묶어 발 자리를 찾습니다. */
function findFeet(P: Float32Array, H: number, span: number): Foot[] {
  const thr = Math.max(0.035 * H, 0.004);
  const g = span * 0.02;
  const cells = new Map<string, number[]>();
  for (let i = 0; i < P.length; i += 3) if (P[i + 1] < thr) {
    const k = `${Math.floor(P[i] / g)},${Math.floor(P[i + 2] / g)}`;
    let l = cells.get(k); if (!l) cells.set(k, (l = [])); l.push(i);
  }
  const seen = new Set<string>();
  const feet: Foot[] = [];
  for (const k of cells.keys()) {
    if (seen.has(k)) continue;
    const stack = [k]; seen.add(k);
    const idx: number[] = [];
    while (stack.length) {
      const c = stack.pop()!;
      idx.push(...cells.get(c)!);
      const [cx, cz] = c.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const n = `${cx + dx},${cz + dz}`;
        if (!seen.has(n) && cells.has(n)) { seen.add(n); stack.push(n); }
      }
    }
    let sx = 0, sz = 0;
    for (const i of idx) { sx += P[i]; sz += P[i + 2]; }
    const x = sx / idx.length, z = sz / idx.length;
    let rr = 0;
    for (const i of idx) rr = Math.max(rr, Math.hypot(P[i] - x, P[i + 2] - z));
    feet.push({ x, z, r: rr, n: idx.length });
  }
  return feet;
}

function fitLegs(mesh: Mesh, base: Params): TemplateFit {
  const P = mesh.positions;
  const b = bounds(P);
  const H = b.hi[1], X = Math.max(b.hi[0], -b.lo[0]);
  const span = Math.max(b.ext[0], b.ext[2]);
  // 몸 가운데 줄: |x|가 작은 점을 앞뒤로 잘라 위·아래를 잽니다.
  const cw = 0.12 * X;
  const NS = 40;
  const lo = new Array(NS).fill(1e9), hi = new Array(NS).fill(-1e9);
  for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i]) < cw && P[i + 1] > 0.06 * H) {
    const s = Math.min(NS - 1, Math.floor(((P[i + 2] - b.lo[2]) / b.ext[2]) * NS));
    lo[s] = Math.min(lo[s], P[i + 1]); hi[s] = Math.max(hi[s], P[i + 1]);
  }
  const slices = [...Array(NS).keys()].filter((s) => hi[s] > lo[s]);
  if (slices.length < 3) throw new Error('몸통을 찾지 못했습니다. 다리 틀은 바닥에서 떠 있는 몸통과 바닥에 닿은 다리가 있는 메시를 받습니다.');
  const zAt = (s: number) => b.lo[2] + ((s + 0.5) / NS) * b.ext[2];
  const zb0 = zAt(slices[0]) - b.ext[2] / NS / 2, zb1 = zAt(slices[slices.length - 1]) + b.ext[2] / NS / 2;
  const yb = median(slices.map((s) => (lo[s] + hi[s]) / 2));
  const br = Math.max(0.01, pct(slices.map((s) => (hi[s] - lo[s]) / 2), 0.7));
  // 발
  let feet = findFeet(P, H, span).filter((f) => Math.abs(f.x) > Math.max(0.1 * X, 0.25 * br) && f.n >= 3);
  // 너무 작은 묶음(바닥에 스친 털 등)은 버립니다.
  const big = Math.max(...feet.map((f) => f.n), 0);
  feet = feet.filter((f) => f.n >= big * 0.12);
  const left = feet.filter((f) => f.x > 0).sort((a, c) => c.z - a.z);
  const right = feet.filter((f) => f.x < 0).sort((a, c) => c.z - a.z);
  const n = Math.min(5, Math.max(left.length, right.length));
  if (!n) throw new Error('바닥에 닿은 발을 찾지 못했습니다. 메시가 바로 서 있는지(위 +Y), 다리가 바닥에 닿는지 보세요.');
  const pairs: { x: number; z: number; r: number }[] = [];
  const many = left.length >= right.length ? left : right, few = left.length >= right.length ? right : left;
  for (let i = 0; i < n; i++) {
    const a = many[i];
    // 짝: 반대쪽에서 z가 가장 가까운 발
    const o = few.length === many.length ? few[i] : few.slice().sort((p, q) => Math.abs(p.z - a.z) - Math.abs(q.z - a.z))[0];
    const x = o && Math.abs(o.z - a.z) < span * 0.15 ? (Math.abs(a.x) + Math.abs(o.x)) / 2 : Math.abs(a.x);
    const z = o && Math.abs(o.z - a.z) < span * 0.15 ? (a.z + o.z) / 2 : a.z;
    pairs.push({ x, z, r: Math.max(a.r, o?.r ?? 0) });
  }
  pairs.sort((a, c) => c.z - a.z);
  const legR = Math.max(0.004, median(pairs.map((f) => f.r)) * 0.9);
  const upright = median(pairs.map((f) => f.x)) < br * 1.4;
  // 몸통·머리 본: 앞 엉덩이 앞쪽 절반을 머리로 둡니다.
  const bl = zb1 - zb0;
  const hipZs = pairs.map((f, i) => {
    const even = n === 1 ? (zb0 + zb1) / 2 : (zb1 - 0.18 * bl) - (0.64 * bl) * (i / (n - 1));
    return Math.min(zb1 - 0.12 * bl, Math.max(zb0 + 0.1 * bl, (f.z + even) / 2));
  });
  const zFrontHip = Math.max(...hipZs);
  const zh = zFrontHip + 0.45 * (zb1 - zFrontHip);
  const hr = Math.max(br * 0.2, (zb1 - zh) / 1.8);
  const p: Params = { ...base };
  p.legRig = 1;
  p.legPairs = n;
  p.legSegments = 3;
  p.legStyle = upright ? 1 : 0;
  p.bodyRadius = br;
  p.legRadius = legR;
  p.abdomen = 0;
  p.headSize = Math.min(1.5, Math.max(0.2, hr / br));
  p.rigBodyY = yb;
  p.rigBodyZ0 = zb0 + 0.35 * br;
  p.rigBodyZ1 = zh;
  const yHead = median(slices.filter((s) => zAt(s) > zh).map((s) => (lo[s] + hi[s]) / 2)) || yb;
  p.rigHeadY0 = yHead; p.rigHeadZ0 = zh;
  p.rigHeadY1 = yHead; p.rigHeadZ1 = zh + 1.4 * hr;
  // 다리 점: 몸 축에서 멀리 떨어진 점(몸·머리 밖)
  const axisDist = (x: number, y: number, z: number) => {
    const zc = Math.min(zb1, Math.max(zb0, z));
    return Math.hypot(x, y - yb, z - zc);
  };
  const legPts: number[] = [];
  for (let i = 0; i < P.length; i += 3) if (axisDist(P[i], P[i + 1], P[i + 2]) > br * 1.25) legPts.push(i);
  const reports: string[] = [];
  let maxLen = 0;
  pairs.forEach((f, i) => {
    const hip: [number, number, number] = upright ? [Math.min(f.x, br * 0.6), yb - br * 0.3, hipZs[i]] : [br * 0.75, yb - br * 0.15, hipZs[i]];
    const foot: [number, number, number] = [f.x, 0, f.z];
    let knee: [number, number, number];
    if (upright) {
      // 선 다리: 거의 곧게. 무릎은 가운데(IK가 앞뒤로 굽힘)
      knee = [(hip[0] + foot[0]) / 2, (hip[1] + foot[1]) / 2, (hip[2] + foot[2]) / 2];
    } else {
      // 벌린 다리: 엉덩이 → 발 가로 선을 따라 가장 높은 점(양쪽)
      const hx = hip[0], hz = hip[2], dx = f.x - hx, dz = f.z - hz, L2 = dx * dx + dz * dz || 1e-9;
      let best = -1, by = -1e9;
      for (const j of legPts) {
        const x = Math.abs(P[j]), z = P[j + 2];
        const tt = ((x - hx) * dx + (z - hz) * dz) / L2;
        if (tt < 0.15 || tt > 0.85) continue;
        const px = hx + dx * tt, pz = hz + dz * tt;
        if (Math.hypot(x - px, z - pz) > Math.sqrt(L2) * 0.18 + legR) continue;
        if (P[j + 1] > by) { by = P[j + 1]; best = j; }
      }
      knee = best >= 0 ? [Math.abs(P[best]), Math.max(P[best + 1] - legR, hip[1] * 0.5), P[best + 2]] : [(hx + f.x) / 2, hip[1] * 1.1, (hz + f.z) / 2];
    }
    const d = (a: number[], c: number[]) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
    let len1: number, len2: number, len3: number, ankle: number[];
    if (upright) {
      const D = d(hip, foot);
      len3 = 0.2 * D;
      ankle = [0, 1, 0];
      const rest = d(hip, [foot[0], foot[1] + len3, foot[2]]);
      len1 = len2 = rest * 0.53;
    } else {
      const tail = d(knee, foot);
      len1 = d(hip, knee) * 1.02;
      len2 = tail * 0.62 * 1.02;
      len3 = tail * 0.38;
      const k = [knee[0] - foot[0], knee[1] - foot[1], knee[2] - foot[2]];
      const kl = Math.hypot(k[0], k[1], k[2]) || 1;
      ankle = [k[0] / kl, k[1] / kl, k[2] / kl];
    }
    maxLen = Math.max(maxLen, len1 + len2 + len3);
    const key = (s: string) => `pair${i + 1}${s}`;
    p[key('HipX')] = hip[0]; p[key('HipY')] = hip[1]; p[key('HipZ')] = hip[2];
    p[key('FootAtX')] = foot[0]; p[key('FootAtZ')] = foot[2];
    p[key('Len1')] = len1; p[key('Len2')] = len2; p[key('Len3')] = len3;
    p[key('AnkleX')] = ankle[0]; p[key('AnkleY')] = ankle[1]; p[key('AnkleZ')] = ankle[2];
    reports.push(`${i + 1}쌍 발 (${(f.x * 100).toFixed(1)}, ${(f.z * 100).toFixed(1)})cm · 다리 ${((len1 + len2 + len3) * 100).toFixed(1)}cm`);
  });
  p.legLength = Math.max(0.08, maxLen);
  p.rideHeight = Math.min(0.9, Math.max(0.15, yb / Math.max(0.08, maxLen)));
  return { params: p, move: [0, 0, 0], turnDeg: 0, report: [`다리 ${n}쌍(${upright ? '선 다리' : '벌린 다리'}) · 몸 높이 ${(yb * 100).toFixed(1)}cm · 몸 반지름 ${(br * 100).toFixed(1)}cm`, ...reports] };
}

// ───────────── 방사형 ─────────────

function fitRadial(mesh: Mesh, base: Params): TemplateFit {
  const P = mesh.positions;
  const b = bounds(P);
  const H = b.hi[1];
  const rs: number[] = [], top: number[] = [];
  let rmax = 0;
  for (let i = 0; i < P.length; i += 3) { const r = Math.hypot(P[i], P[i + 2]); rs.push(r); rmax = Math.max(rmax, r); if (P[i + 1] > 0.55 * H) top.push(r); }
  // 팔 수: 바깥쪽 점의 각도 분포에서 봉우리를 셉니다.
  const NB = 90;
  const hist = new Array(NB).fill(0);
  for (let i = 0, v = 0; i < P.length; i += 3, v++) if (rs[v] > 0.5 * rmax && P[i + 1] < 0.4 * H) {
    const a = (Math.atan2(P[i], P[i + 2]) + 2 * Math.PI) % (2 * Math.PI);
    hist[Math.floor((a / (2 * Math.PI)) * NB) % NB] += 1;
  }
  const sm = hist.map((_, i) => [-2, -1, 0, 1, 2].reduce((s, d) => s + hist[(i + d + NB) % NB] * (3 - Math.abs(d)), 0));
  const mx = Math.max(...sm);
  const peaks: number[] = [];
  for (let i = 0; i < NB; i++) {
    const v = sm[i];
    if (v < 0.2 * mx) continue;
    let isMax = true;
    for (let d = -3; d <= 3; d++) if (d && sm[(i + d + NB) % NB] > v) isMax = false;
    if (isMax && !peaks.some((q) => Math.min(Math.abs(q - i), NB - Math.abs(q - i)) < 4)) peaks.push(i);
  }
  const p: Params = { ...base };
  const arms = peaks.length >= 3 ? Math.min(10, peaks.length) : Math.round(base.arms);
  p.arms = arms;
  // 몸 반지름: 위쪽 점의 가로 반지름
  const R = Math.max(0.04, pct(top, 0.85) / 0.95);
  p.bodyRadius = R;
  // 팔 굵기: 팔 가운데쯤 높이
  const mid: number[] = [];
  for (let i = 0, v = 0; i < P.length; i += 3, v++) if (rs[v] > 0.45 * rmax && rs[v] < 0.6 * rmax) mid.push(P[i + 1]);
  const taper = base.taper ?? 0.75;
  // 이웃 팔 뿌리가 붙지 않게(뿌리 간격 = 몸 테두리 둘레 / 팔 수) 굵기를 줄입니다.
  const ar = Math.min(0.75 * 0.9 * R * Math.sin(Math.PI / arms), Math.max(0.01, (pct(mid, 0.9) / 2) / (1 - 0.5 * taper)));
  p.armRadius = ar;
  const flat = (p.mantleHeight ?? 1.5) <= 0.01;
  const y0 = flat ? Math.max(ar, R * 0.3) : R * 0.95 + ar * 0.5;
  p.mantleHeight = H > y0 + R ? Math.min(3, Math.max(0.05, (H - y0 - 0.75 * R) / (1.02 * R))) : 0;
  p.armLength = Math.max(0.12, rmax - 0.9 * R + 0.5 * y0);
  // 돌리기: 틀의 팔 각도(2πi/n, 홀수면 +90°)에 봉우리를 맞춥니다.
  let turn = 0;
  if (peaks.length >= 3) {
    const step = 360 / arms, off = arms % 2 ? 90 : 0;
    let sx = 0, sy = 0;
    for (const q of peaks) {
      const a = ((q + 0.5) / NB) * 360;
      const rel = ((((a - off) % step) + step) % step) / step * 2 * Math.PI;
      sx += Math.cos(rel); sy += Math.sin(rel);
    }
    const delta = (Math.atan2(sy, sx) / (2 * Math.PI)) * step; // 봉우리가 틀 각도보다 앞선 양
    turn = -delta; // atan2(x, z) 각도가 줄어드는 쪽으로 돌림
  }
  return { params: p, move: [0, 0, 0], turnDeg: turn, report: [`팔 ${arms}개${peaks.length >= 3 ? '(메시에서 셈)' : '(못 셈, 그대로)'} · 몸 반지름 ${(R * 100).toFixed(1)}cm · 팔 길이 ${(p.armLength * 100).toFixed(1)}cm · 돌림 ${turn.toFixed(1)}°`] };
}

// ───────────── 척추 파동 · 사슬 ─────────────

/** 앞뒤(Z)로 잘라 단면마다 위·아래·폭을 잽니다. u = 0이 뒤, 1이 앞. */
function zSlices(P: Float32Array, NS = 30) {
  const b = bounds(P);
  const lo = new Array(NS).fill(1e9), hi = new Array(NS).fill(-1e9), xl = new Array(NS).fill(1e9), xh = new Array(NS).fill(-1e9);
  for (let i = 0; i < P.length; i += 3) {
    const s = Math.min(NS - 1, Math.floor(((P[i + 2] - b.lo[2]) / b.ext[2]) * NS));
    lo[s] = Math.min(lo[s], P[i + 1]); hi[s] = Math.max(hi[s], P[i + 1]); xl[s] = Math.min(xl[s], P[i]); xh[s] = Math.max(xh[s], P[i]);
  }
  // 반폭: 단면 가운데에서 잽니다(굽이친 뱀은 단면이 옆으로 비켜 있음).
  const w = xl.map((v, s) => (xh[s] > v ? (xh[s] - v) / 2 : 0));
  const at = (u0: number, u1: number) => [...Array(NS).keys()].filter((s) => (s + 0.5) / NS >= u0 && (s + 0.5) / NS <= u1 && hi[s] > lo[s]);
  return { b, lo, hi, w, at };
}

function fitSpineWave(mesh: Mesh, base: Params): TemplateFit {
  const S = zSlices(mesh.positions);
  const p: Params = { ...base };
  p.length = S.b.ext[2];
  const body = S.at(0.3, 0.9);
  p.bodyHeight = Math.max(0.03, median(body.map((s) => S.hi[s] - S.lo[s])));
  p.bodyWidth = Math.max(0.02, 2 * median(S.at(0.35, 0.75).map((s) => S.w[s])));
  const midY = median(body.map((s) => (S.hi[s] + S.lo[s]) / 2));
  const y = Math.max(p.bodyHeight * 1.2, 0.05);
  return { params: p, move: [0, y - midY, 0], turnDeg: 0, report: [`길이 ${(p.length * 100).toFixed(1)}cm · 몸 높이 ${(p.bodyHeight * 100).toFixed(1)}cm · 두께 ${(p.bodyWidth * 100).toFixed(1)}cm`] };
}

function fitChain(mesh: Mesh, base: Params): TemplateFit {
  const p: Params = { ...base };
  if ((base.upright ?? 0) >= 0.5) {
    // 선 사슬(촉수): 세로로 잘라 굵기를 잽니다.
    const P = mesh.positions, b = bounds(P), H = b.hi[1];
    const NS = 20, w = new Array(NS).fill(0);
    for (let i = 0; i < P.length; i += 3) { const s = Math.min(NS - 1, Math.floor((P[i + 1] / H) * NS)); w[s] = Math.max(w[s], Math.hypot(P[i], P[i + 2])); }
    p.length = H;
    const r0 = Math.max(0.01, median(w.slice(2, 5)));
    p.radius = r0;
    p.taper = Math.min(0.9, Math.max(0, 1 - median(w.slice(NS - 4, NS - 1)) / r0));
    return { params: p, move: [0, 0, 0], turnDeg: 0, report: [`세운 사슬 · 길이 ${(H * 100).toFixed(1)}cm · 뿌리 반지름 ${(r0 * 100).toFixed(1)}cm`] };
  }
  const S = zSlices(mesh.positions);
  p.length = S.b.ext[2];
  const half = (s: number) => Math.max(S.w[s], (S.hi[s] - S.lo[s]) / 2);
  const r0 = Math.max(0.01, median(S.at(0.6, 0.85).map(half)));
  p.radius = r0;
  p.taper = Math.min(0.9, Math.max(0, 1 - median(S.at(0.03, 0.12).map(half)) / r0));
  const head = median(S.at(0.9, 0.98).map((s) => S.w[s]));
  p.headSize = head > r0 * 1.1 ? Math.min(2.5, head / r0) : 0;
  const midY = median(S.at(0.2, 0.8).map((s) => (S.hi[s] + S.lo[s]) / 2));
  return { params: p, move: [0, r0 - midY, 0], turnDeg: 0, report: [`누운 사슬 · 길이 ${(p.length * 100).toFixed(1)}cm · 반지름 ${(r0 * 100).toFixed(1)}cm · 머리 ${p.headSize ? `${p.headSize.toFixed(2)}배` : '없음'}`] };
}

// ───────────── 가지 ─────────────

function fitBranch(mesh: Mesh, base: Params, colors: Colors): TemplateFit {
  const P = mesh.positions, b = bounds(P), H = b.hi[1];
  const low: number[] = [];
  for (let i = 0; i < P.length; i += 3) if (P[i + 1] < 0.08 * H) low.push(Math.hypot(P[i], P[i + 2]));
  const p: Params = { ...base, radius: Math.max(0.01, median(low)) };
  for (let it = 0; it < 3; it++) {
    const bb = buildCreature('branch', p, [], colors, false);
    let top = 0;
    for (const x of bb.skeleton.bones) top = Math.max(top, x.tail[1], x.head[1]);
    p.length = Math.min(2.5, Math.max(0.1, p.length * (H * 0.95) / Math.max(1e-3, top)));
  }
  return { params: p, move: [0, 0, 0], turnDeg: 0, report: [`키 ${(H * 100).toFixed(1)}cm · 줄기 반지름 ${(p.radius * 100).toFixed(1)}cm · 줄기 길이 ${(p.length * 100).toFixed(1)}cm (가지 방향은 틀 그대로)`] };
}

// ───────────── 대리 몸 웨이트 새기 고치기 ─────────────

/** 대리 몸(도형) 표면 점에서 관계없는 본으로 새는 웨이트 수(전체 검사와 같은 1cm 간격). */
export function proxyLeaks(t: TemplateId, p: Params, colors: Colors, spacing = 0.01): number {
  const b = buildCreature(t, p, [], colors, false);
  const pps = prepareParts(b.parts);
  const names = b.skeleton.bones.map((x) => x.name);
  const lo: Vec3 = [1e9, 1e9, 1e9], hi: Vec3 = [-1e9, -1e9, -1e9];
  for (const pp of pps) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], pp.bound.center[a] - pp.bound.radius); hi[a] = Math.max(hi[a], pp.bound.center[a] + pp.bound.radius); }
  const pts = surfacePoints(pps, lo, hi, spacing);
  const w = prepareWeights(pps, names, b.skeleton);
  const same = lineageTable(b.skeleton);
  const scratch = new Float64Array(pps.length);
  let leaks = 0;
  for (const q of pts) {
    const vw = weightsAt(w, q, scratch);
    if (vw.bones.some((bn, i) => vw.weights[i] > 0.01 && !same(bn, vw.ownerBone))) leaks++;
  }
  return leaks;
}

/** 틀마다 가늘게 할 값(이웃 부위가 붙어 웨이트가 샐 때) */
const THIN: Partial<Record<TemplateId, string[]>> = { legs: ['legRadius'], radial: ['armRadius'], spineWave: ['pectoralFin'], chain: ['radius'], branch: ['radius', 'radiusRatio'] };

/** 대리 몸에서 웨이트가 새면 굵기 값을 15%씩 줄입니다(최대 5번). 겉모습(원본 메시)은 그대로이고 웨이트 대리 몸만 가늘어집니다. */
export function thinUntilClean(t: TemplateId, p: Params, colors: Colors): { params: Params; before: number; after: number; steps: number } {
  const tpl = templateOf(t);
  let q = { ...p };
  const before = proxyLeaks(t, q, colors);
  let after = before, steps = 0;
  while (after > 0 && steps < 5) {
    for (const k of THIN[t] ?? []) if (q[k] !== undefined) q[k] *= 0.85;
    q = clampParams(tpl, q);
    after = proxyLeaks(t, q, colors);
    steps++;
  }
  return { params: after <= before ? q : p, before, after: Math.min(after, before), steps };
}
