// 로우폴리 표면. 뼈대·부품·움직임은 클레이와 같고 표면만 다릅니다(기획서 7.2절).
//  - 부품별 방식(pieces): 부품마다 면 수가 적은 도형을 만들어 본에 100% 붙입니다. 웨이트 계산이 없고 관절이 찌그러지지 않습니다.
//  - 한 덩어리 방식(joined): 클레이와 같은 SDF 몸을 뽑아 강하게 면을 줄입니다. 웨이트는 SDF 거리에서 구하고, 관절 근처는 덜 줄입니다.
// 둘 다 면마다 단색·평면 셰이딩입니다. 그러려면 면끼리 정점을 나눠야 하므로 정점 수 = 삼각형 수 × 3입니다.
import { decimate } from './decimate.ts';
import { FINGERS } from './humanoid.ts';
import { type Vec3, clamp, mat3MulVec, v3 } from './math.ts';
import { type Mesh, extractMesh } from './mesh.ts';
import { type Part, type PreparedPart, prepareParts } from './parts.ts';
import { mixPattern } from './pattern.ts';
import { PROFILE_HEAD, loftSample, profilePointCount, profileRimPoint, profileSection } from './profile.ts';
import type { SkinData } from './skinning.ts';
import { type HelperTriple, MAX_INFLUENCES, type WeightPrep, applyJointHelpers, colorAt, weightsAt } from './weights.ts';

/** generated: 생성 모델이 만든 메시(설계 JSON source)를 그대로 겉모습으로 쓰고, 도형 몸은 웨이트 대리로만 씁니다(사람형만). */
export type Style = 'clay' | 'lowpolyPieces' | 'lowpolyJoined' | 'generated';
export const STYLES: Style[] = ['clay', 'lowpolyPieces', 'lowpolyJoined', 'generated'];
export const STYLE_LABEL: Record<Style, string> = { clay: '클레이', lowpolyPieces: '로우폴리 · 부품별', lowpolyJoined: '로우폴리 · 한 덩어리', generated: '생성 메시' };

/** 평면 셰이딩 메시: 면마다 정점 3개를 따로 갖습니다. corner[i] = 이 정점이 나뉘기 전 원래 정점 번호(웨이트 계산용) */
export interface FlatMesh { mesh: Mesh; colors: Float32Array; corner: Uint32Array }

const isFingerBone = (n: string) => FINGERS.some((f) => n.includes(f)) && /(Proximal|Intermediate|Distal)$/.test(n);

// ---------------------------------------------------------------- 부품별 방식

/** 부품의 로컬 도형(+Y가 길이 방향). 정점은 실제 SDF 표면 위에 둡니다. */
function pieceLocal(p: Part, sides: number): { pos: Vec3[]; tri: number[] } {
  const pos: Vec3[] = [];
  const tri: number[] = [];
  const ring = (y: number, r: number, twist = 0) => {
    const start = pos.length;
    for (let i = 0; i < sides; i++) {
      const a = ((i + twist) / sides) * Math.PI * 2;
      pos.push([Math.cos(a) * r, y, Math.sin(a) * r]);
    }
    return start;
  };
  const band = (a: number, b: number) => {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      tri.push(a + i, b + i, b + j, a + i, b + j, a + j);
    }
  };
  const fan = (ringStart: number, tip: Vec3, up: boolean) => {
    const t = pos.length;
    pos.push(tip);
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (up) tri.push(ringStart + i, t, ringStart + j);
      else tri.push(ringStart + i, ringStart + j, t);
    }
  };
  const s = p.size;
  switch (p.shape) {
    case 'capsule':
    case 'roundCone': {
      const L = s[0];
      const r0 = s[1];
      const r1 = p.shape === 'capsule' ? s[1] : s[2];
      // 끝 반구는 45° 고리 하나 + 꼭짓점으로 줄입니다. 손가락처럼 작은 부품은 고리를 뺍니다.
      const capRing = sides >= 6;
      const c = Math.SQRT1_2;
      const a0 = ring(0, r0);
      const a1 = ring(L, r1);
      band(a0, a1);
      if (capRing) {
        const b0 = ring(-r0 * c, r0 * c, 0.5);
        const b1 = ring(L + r1 * c, r1 * c, 0.5);
        // 반 칸 돌린 고리와 잇기(삼각형 띠)
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides;
          tri.push(b0 + i, a0 + i, a0 + j);
          tri.push(b0 + i, a0 + j, b0 + j);
          tri.push(a1 + i, b1 + i, a1 + j);
          tri.push(a1 + j, b1 + i, b1 + j);
        }
        fan(b0, [0, -r0, 0], false);
        fan(b1, [0, L + r1, 0], true);
      } else {
        fan(a0, [0, -r0, 0], false);
        fan(a1, [0, L + r1, 0], true);
      }
      break;
    }
    case 'ellipsoid': {
      // 위도 고리 3개(−45°, 0°, 45°) + 두 극
      const lat = [-Math.PI / 4, 0, Math.PI / 4];
      const rings = lat.map((t, k) => ring(Math.sin(t) * s[1], Math.cos(t), k % 2 ? 0.5 : 0));
      for (const st of rings) for (let i = 0; i < sides; i++) { pos[st + i][0] *= s[0]; pos[st + i][2] *= s[2]; }
      for (let k = 0; k < rings.length - 1; k++) {
        const a = rings[k], b = rings[k + 1];
        const shift = k % 2 === 0; // 아래 고리가 반 칸 덜 돌아 있음
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides;
          if (shift) tri.push(a + i, b + i, a + j, a + j, b + i, b + j);
          else tri.push(a + i, b + i, b + j, a + i, b + j, a + j);
        }
      }
      fan(rings[0], [0, -s[1], 0], false);
      fan(rings[2], [0, s[1], 0], true);
      break;
    }
    case 'profile': {
      // 윤곽 껍질: 조절점마다(점 사이 한 번 더) 단면 고리 + 두 끝 뚜껑. 홈은 부품별 방식에서 뺍니다.
      const n = profilePointCount(s);
      const ys: number[] = [];
      for (let i = 0; i < n; i++) {
        const y = s[PROFILE_HEAD + i * 4];
        if (i > 0) ys.push((ys[ys.length - 1] + y) / 2);
        ys.push(y);
      }
      const rings = ys.map((y, k) => {
        const st = pos.length;
        for (let i = 0; i < sides; i++) pos.push(profileRimPoint(s, y, ((i + (k % 2 ? 0.5 : 0)) / sides) * Math.PI * 2));
        return st;
      });
      for (let k = 0; k < rings.length - 1; k++) {
        const a = rings[k], b = rings[k + 1];
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides;
          // 고리를 반 칸씩 엇갈려 돌렸으므로 삼각형 띠로 잇습니다(+Y가 길이, 바깥을 보는 감김).
          if (k % 2 === 0) tri.push(a + i, b + i, a + j, a + j, b + i, b + j);
          else tri.push(a + i, b + i, b + j, a + i, b + j, a + j);
        }
      }
      const cap = (st: number, y: number, up: boolean) => {
        const c = pos.length;
        let cx = 0, cz = 0;
        for (let i = 0; i < sides; i++) { cx += pos[st + i][0]; cz += pos[st + i][2]; }
        pos.push([cx / sides, y, cz / sides]);
        for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; if (up) tri.push(st + i, c, st + j); else tri.push(st + i, st + j, c); }
      };
      cap(rings[0], ys[0], false);
      cap(rings[rings.length - 1], ys[ys.length - 1], true);
      break;
    }
    case 'roundBox': {
      // 모서리를 깎은 상자: 각 면을 둥근 반경만큼 안으로 줄인 8각 단면 2개 + 위아래 뚜껑
      const [hx, hy, hz, r] = s;
      const ch = Math.min(r, hx, hz) * 0.8;
      const oct = (y: number, shrink: number) => {
        const st = pos.length;
        const x = hx - shrink, z = hz - shrink, cx = Math.max(0, x - ch), cz = Math.max(0, z - ch);
        for (const q of [[x, -cz], [x, cz], [cx, z], [-cx, z], [-x, cz], [-x, -cz], [-cx, -z], [cx, -z]] as [number, number][]) pos.push([q[0], y, q[1]]);
        return st;
      };
      const yb = Math.min(r, hy) * 0.8;
      const bot = oct(-hy, yb * 0.6);
      const mid0 = oct(-hy + yb, 0);
      const mid1 = oct(hy - yb, 0);
      const top = oct(hy, yb * 0.6);
      const n = 8;
      const bandN = (a: number, b: number) => { for (let i = 0; i < n; i++) { const j = (i + 1) % n; tri.push(a + i, b + i, b + j, a + i, b + j, a + j); } };
      bandN(bot, mid0);
      bandN(mid0, mid1);
      bandN(mid1, top);
      // 뚜껑(8각형 부채꼴)
      for (let i = 1; i < n - 1; i++) { tri.push(bot, bot + i, bot + i + 1); tri.push(top, top + i + 1, top + i); }
      break;
    }
  }
  return { pos, tri };
}

// ---------------------------------------------------------------- 고리 조각(facets)

/**
 * facets가 있는 부품: 고리(같은 정점 수)를 줄줄이 이은 매끈한 조각입니다. 정점을 이웃 면과 나눠 법선이 부드럽고, 색은 정점마다 줍니다.
 *  - 윤곽 껍질: 고리 rows + 1개를 곡선을 따라 고르게(loft는 점 번호 기준) 뽑습니다. 고리 정점 s의 각도 a = s/facets·360°(0 = 왼쪽 +X, 90 = 위).
 *  - 타원체: 위도 고리(facets/2 + 2개, 극은 한 점으로 모임)
 *  - 둥근 막대(capsule·roundCone): 아래 끝점, 아래 45°, 아래 적도, 위 적도, 위 45°, 위 끝점의 고리 6개
 * 넓이가 0인 면은 빼고, 감김은 부피가 양수가 되도록 한꺼번에 맞춥니다.
 */
function ringRings(p: Part, sides: number): { rings: Vec3[][]; colorOf: (s: number, r: number) => Vec3 } | null {
  const s = p.size;
  const base = () => p.color;
  switch (p.shape) {
    case 'profile': {
      const spec = p.profile;
      const n = profilePointCount(s);
      const rows = p.rows ?? Math.max(2, (n - 1) * 2);
      const ex = 2 + 6 * clamp(s[0], 0, 1);
      const soft = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / ex);
      const center = s[6];
      const lines = spec?.lines ?? [];
      const half = 180 / sides;
      const lineAt = (k: number) => {
        const deg = (k / sides) * 360;
        return lines.find((l) => Math.abs(((((deg - l.angle) % 360) + 540) % 360) - 180) < half - 1e-9);
      };
      const dips = Array.from({ length: sides }, (_, k) => lineAt(k));
      const yA = s[PROFILE_HEAD], yB = s[PROFILE_HEAD + (n - 1) * 4];
      const rings: Vec3[][] = [];
      for (let r = 0; r <= rows; r++) {
        const t = r / rows;
        let y: number, w: number, T: number, B: number;
        if (spec?.curve === 'loft') [y, w, T, B] = loftSample(spec.points, t);
        else { y = yA + (yB - yA) * t; const c = profileSection(s, y); w = c.w; T = c.t; B = c.b; }
        const mid = -B + center * (T + B);
        rings.push(Array.from({ length: sides }, (_, k) => {
          const a = (k / sides) * Math.PI * 2, cy = soft(Math.sin(a)), dip = 1 - (dips[k]?.depth ?? 0);
          // 0° = 왼쪽(+X 월드): 로컬 X는 월드 -X를 보므로 부호를 뒤집습니다(skeleton.ts profileFrame).
          return [-soft(Math.cos(a)) * Math.max(0, w) * dip, y, mid + cy * (cy > 0 ? T - mid : mid + B) * dip];
        }));
      }
      return { rings, colorOf: (k) => { const l = dips[k]; return l ? l.color ?? v3.scale(p.color, 0.72) : p.color; } };
    }
    case 'ellipsoid': {
      const rows = Math.floor(sides / 2) + 1;
      return {
        rings: Array.from({ length: rows + 1 }, (_, r) => {
          const a = -Math.PI / 2 + (Math.PI * r) / rows;
          return Array.from({ length: sides }, (_, k): Vec3 => {
            const b = (k / sides) * Math.PI * 2;
            return [Math.cos(a) * Math.cos(b) * s[0], Math.sin(a) * s[1], Math.cos(a) * Math.sin(b) * s[2]];
          });
        }),
        colorOf: base,
      };
    }
    case 'capsule':
    case 'roundCone': {
      const L = s[0], r0 = s[1], r1 = p.shape === 'capsule' ? s[1] : s[2];
      const prof: [number, number][] = [[0, -r0], [0.75 * r0, -0.66 * r0], [r0, 0], [r1, L], [0.75 * r1, L + 0.66 * r1], [0, L + r1]];
      return {
        rings: prof.map(([r, y]) => Array.from({ length: sides }, (_, k): Vec3 => {
          const a = (k / sides) * Math.PI * 2;
          return [Math.cos(a) * r, y, Math.sin(a) * r];
        })),
        colorOf: base,
      };
    }
    default:
      return null;
  }
}

/** 고리들을 이은 삼각형(정점 번호는 고리 순서 × facets). 넓이 0인 면은 빼고 부피가 양수가 되게 감김을 맞춥니다. */
function stitchRings(world: Vec3[], rings: number, sides: number): number[] {
  const mid = Math.floor(rings / 2);
  let c: Vec3 = [0, 0, 0];
  for (let k = 0; k < sides; k++) c = v3.add(c, v3.scale(world[mid * sides + k], 1 / sides));
  const faces: number[] = [];
  let volume = 0;
  const face = (a: number, b: number, d: number) => {
    const n = v3.cross(v3.sub(world[b], world[a]), v3.sub(world[d], world[a]));
    if (v3.len(n) < 1e-10) return;
    volume += v3.dot(n, v3.sub(world[a], c));
    faces.push(a, b, d);
  };
  for (let r = 0; r < rings - 1; r++) for (let k = 0; k < sides; k++) {
    const a = r * sides + k, b = r * sides + ((k + 1) % sides);
    face(a, a + sides, b);
    face(b, a + sides, b + sides);
  }
  if (volume <= 0) for (let i = 0; i < faces.length; i += 3) [faces[i + 1], faces[i + 2]] = [faces[i + 2], faces[i + 1]];
  return faces;
}

/** 부품 크기에 따라 단면 각 수를 고릅니다. 손가락은 4각, 팔다리·몸통은 6~8각 */
function sidesFor(p: Part): number {
  if (isFingerBone(p.bone)) return 4;
  if (p.shape === 'profile') return 10;
  const r = p.shape === 'ellipsoid' ? Math.max(p.size[0], p.size[2]) : p.shape === 'roundBox' ? Math.max(p.size[0], p.size[2]) : Math.max(p.size[1], p.size[2] ?? 0);
  return r > 0.07 ? 8 : r > 0.012 ? 6 : 4;
}

/** 부품별 방식: 부품마다 낮은 다각형을 만들고 그 본에 100% 붙입니다. facets가 있는 부품은 고리를 이은 매끈한 조각입니다. */
export function buildPieces(parts: Part[], boneNames: string[]): { flat: FlatMesh; skin: SkinData; partOfFace: Int32Array } {
  const boneIdx = new Map(boneNames.map((n, i) => [n, i]));
  const P: number[] = [];
  const N: number[] = [];
  const C: number[] = [];
  const J: number[] = [];
  const I: number[] = [];
  const pf: number[] = [];
  const pps = prepareParts(parts);
  pps.forEach((pp, pi) => {
    const p = pp.part;
    const bone = boneIdx.get(p.bone);
    if (bone === undefined) throw new Error(`부품 ${p.id}의 본 ${p.bone}이 뼈대에 없습니다.`);
    const toWorld = (q: Vec3) => v3.add(p.position, mat3MulVec(pp.rot, q));
    const rr = p.facets ? ringRings(p, p.facets) : null;
    if (rr && p.facets) {
      // 고리 조각: 정점을 나눠 쓰고 법선은 둘레 면 법선(넓이 가중)의 평균입니다.
      const sides = p.facets;
      const local = rr.rings.flat();
      const world = local.map(toWorld);
      const tri = stitchRings(world, rr.rings.length, sides);
      const start = P.length / 3;
      const nrm = world.map((): Vec3 => [0, 0, 0]);
      for (let t = 0; t < tri.length; t += 3) {
        const [a, b, d] = [tri[t], tri[t + 1], tri[t + 2]];
        const n = v3.cross(v3.sub(world[b], world[a]), v3.sub(world[d], world[a]));
        for (const k of [a, b, d]) nrm[k] = v3.add(nrm[k], n);
        I.push(start + a, start + b, start + d);
        pf.push(pi);
      }
      world.forEach((w, k) => {
        const r = Math.floor(k / sides), si = k % sides;
        const base = rr.colorOf(si, r);
        const col = p.pattern ? mixPattern(base, p.pattern, local[k], p.size) : base;
        const l = v3.len(nrm[k]);
        P.push(...w);
        N.push(...(l > 0 ? v3.scale(nrm[k], 1 / l) : [0, 1, 0]));
        C.push(...col);
        J.push(bone);
      });
      return;
    }
    const { pos, tri } = pieceLocal(p, sidesFor(p));
    const world = pos.map(toWorld);
    for (let t = 0; t < tri.length; t += 3) {
      // 무늬가 있으면 면 가운데의 무늬 색으로 칠합니다(면마다 단색).
      const col = p.pattern ? mixPattern(p.color, p.pattern, v3.scale(v3.add(v3.add(pos[tri[t]], pos[tri[t + 1]]), pos[tri[t + 2]]), 1 / 3), p.size) : p.color;
      const [w0, w1, w2] = [world[tri[t]], world[tri[t + 1]], world[tri[t + 2]]];
      const n = v3.cross(v3.sub(w1, w0), v3.sub(w2, w0));
      const l = v3.len(n) || 1;
      for (const w of [w0, w1, w2]) { I.push(P.length / 3); P.push(...w); N.push(n[0] / l, n[1] / l, n[2] / l); C.push(...col); J.push(bone); }
      pf.push(pi);
    }
  });
  const positions = Float32Array.from(P);
  const nV = positions.length / 3;
  const joints = new Uint16Array(nV * 4);
  const weights = new Float32Array(nV * 4);
  for (let i = 0; i < nV; i++) { joints[i * 4] = J[i]; weights[i * 4] = 1; }
  const mesh: Mesh = { positions, indices: Uint32Array.from(I), normals: Float32Array.from(N) };
  return { flat: { mesh, colors: Float32Array.from(C), corner: new Uint32Array(nV).map((_, i) => i) }, skin: { joints, weights }, partOfFace: Int32Array.from(pf) };
}

// ---------------------------------------------------------------- 한 덩어리 방식

export interface JoinedOptions {
  targetTriangles?: number;
  /** 이음매(웨이트가 섞이는 곳) 정점의 덜 줄이기 배율 */
  jointImportance?: number;
  /** 손가락 정점의 덜 줄이기 배율 */
  fingerImportance?: number;
}

export const JOINED_DEFAULTS = { targetTriangles: 3000, jointImportance: 4, fingerImportance: 6 };

/** 한 덩어리 방식의 공유 정점 메시(아직 나누기 전). 웨이트는 이 정점에서 구한 뒤 나눈 정점에 그대로 복사합니다. */
export function buildJoinedShared(pps: PreparedPart[], wPrep: WeightPrep, boneNames: string[], cell: number, opt: JoinedOptions = {}): { shared: Mesh; rawTriangles: number; cell: number } {
  const o = { targetTriangles: opt.targetTriangles ?? JOINED_DEFAULTS.targetTriangles, jointImportance: opt.jointImportance ?? JOINED_DEFAULTS.jointImportance, fingerImportance: opt.fingerImportance ?? JOINED_DEFAULTS.fingerImportance };
  const raw = extractMesh(pps, { cell });
  const n = raw.positions.length / 3;
  const importance = new Float32Array(n).fill(1);
  const scratch = new Float64Array(pps.length);
  for (let i = 0; i < n; i++) {
    const vw = weightsAt(wPrep, [raw.positions[i * 3], raw.positions[i * 3 + 1], raw.positions[i * 3 + 2]], scratch);
    if (vw.ownerBone >= 0 && isFingerBone(boneNames[vw.ownerBone])) importance[i] = o.fingerImportance;
    else if ((vw.weights[0] ?? 1) < 0.92) importance[i] = o.jointImportance;
  }
  const shared = decimate(raw, { targetTriangles: o.targetTriangles, importance });
  return { shared, rawTriangles: raw.indices.length / 3, cell };
}

/** 공유 정점 메시를 면마다 나눠 평면 셰이딩 메시로 만듭니다. 색은 면 가운데의 부품 색입니다. */
export function flatten(shared: Mesh, pps: PreparedPart[]): FlatMesh {
  const nT = shared.indices.length / 3;
  const positions = new Float32Array(nT * 9);
  const colors = new Float32Array(nT * 9);
  const corner = new Uint32Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    const c: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const v = shared.indices[t * 3 + k];
      corner[t * 3 + k] = v;
      for (let a = 0; a < 3; a++) { positions[t * 9 + k * 3 + a] = shared.positions[v * 3 + a]; c[a] += shared.positions[v * 3 + a] / 3; }
    }
    const col = colorAt(pps, c);
    for (let k = 0; k < 3; k++) colors.set(col, t * 9 + k * 3);
  }
  const indices = new Uint32Array(nT * 3).map((_, i) => i);
  return { mesh: { positions, indices, normals: flatNormals(positions) }, colors, corner };
}

/** 공유 정점에서 웨이트를 구하고 나눈 정점에 복사합니다. 같은 자리의 정점은 같은 웨이트라 움직여도 틈이 생기지 않습니다. */
export function joinedSkin(shared: Mesh, flat: FlatMesh, w: WeightPrep, triples: HelperTriple[]): SkinData {
  const n = shared.positions.length / 3;
  const sj = new Uint16Array(n * 4);
  const sw = new Float32Array(n * 4);
  const scratch = new Float64Array(w.pps.length);
  for (let i = 0; i < n; i++) {
    const raw = weightsAt(w, [shared.positions[i * 3], shared.positions[i * 3 + 1], shared.positions[i * 3 + 2]], scratch);
    const vw = triples.length ? applyJointHelpers(raw, triples) : raw;
    for (let k = 0; k < MAX_INFLUENCES; k++) { sj[i * 4 + k] = vw.bones[k] ?? 0; sw[i * 4 + k] = vw.weights[k] ?? 0; }
  }
  const m = flat.corner.length;
  const joints = new Uint16Array(m * 4);
  const weights = new Float32Array(m * 4);
  for (let i = 0; i < m; i++) { joints.set(sj.subarray(flat.corner[i] * 4, flat.corner[i] * 4 + 4), i * 4); weights.set(sw.subarray(flat.corner[i] * 4, flat.corner[i] * 4 + 4), i * 4); }
  return { joints, weights };
}

/** 면 법선을 세 정점에 똑같이 줍니다(평면 셰이딩). */
export function flatNormals(positions: Float32Array): Float32Array {
  const n = new Float32Array(positions.length);
  for (let t = 0; t < positions.length; t += 9) {
    const ux = positions[t + 3] - positions[t], uy = positions[t + 4] - positions[t + 1], uz = positions[t + 5] - positions[t + 2];
    const vx = positions[t + 6] - positions[t], vy = positions[t + 7] - positions[t + 1], vz = positions[t + 8] - positions[t + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = 0; k < 9; k += 3) { n[t + k] = nx; n[t + k + 1] = ny; n[t + k + 2] = nz; }
  }
  return n;
}

/** 나눈 정점을 위치가 같은 것끼리 다시 묶어 공유 정점 메시로 봅니다(덩어리 수·부피 검사용). */
export function weldFlat(flat: Mesh): Mesh {
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx = new Uint32Array(flat.indices.length);
  for (let i = 0; i < flat.positions.length / 3; i++) {
    const key = `${flat.positions[i * 3]},${flat.positions[i * 3 + 1]},${flat.positions[i * 3 + 2]}`;
    let v = map.get(key);
    if (v === undefined) { v = pos.length / 3; map.set(key, v); pos.push(flat.positions[i * 3], flat.positions[i * 3 + 1], flat.positions[i * 3 + 2]); }
    idx[i] = v;
  }
  const positions = Float32Array.from(pos);
  return { positions, indices: idx, normals: new Float32Array(positions.length) };
}

