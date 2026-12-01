// 단순 도형풍(로우폴리) 표면. 뼈대·부품·움직임은 클레이와 같고 표면만 다릅니다(기획서 7.2절).
//  - 조각 방식(pieces): 부품마다 면 수가 적은 도형을 만들어 본에 100% 붙입니다. 웨이트 계산이 없고 관절이 찌그러지지 않습니다.
//  - 이은 방식(joined): 클레이와 같은 SDF 몸을 뽑아 강하게 면을 줄입니다. 웨이트는 SDF 거리에서 구하고, 관절 근처는 덜 줄입니다.
// 둘 다 면마다 단색·평면 셰이딩입니다. 그러려면 면끼리 정점을 나눠야 하므로 정점 수 = 삼각형 수 × 3입니다.
import { decimate } from './decimate.ts';
import { FINGERS } from './humanoid.ts';
import { type Vec3, mat3MulVec, v3 } from './math.ts';
import { type Mesh, extractMesh } from './mesh.ts';
import { type Part, type PreparedPart, prepareParts } from './parts.ts';
import type { SkinData } from './skinning.ts';
import { type HelperTriple, MAX_INFLUENCES, type WeightPrep, applyJointHelpers, colorAt, weightsAt } from './weights.ts';

/** generated: 생성 모델이 만든 메시(설계 JSON source)를 그대로 겉모습으로 쓰고, 도형 몸은 웨이트 대리로만 씁니다(사람형만). */
export type Style = 'clay' | 'lowpolyPieces' | 'lowpolyJoined' | 'generated';
export const STYLES: Style[] = ['clay', 'lowpolyPieces', 'lowpolyJoined', 'generated'];
export const STYLE_LABEL: Record<Style, string> = { clay: '클레이', lowpolyPieces: '도형풍 · 조각', lowpolyJoined: '도형풍 · 이은', generated: '생성 메시' };

/** 평면 셰이딩 메시: 면마다 정점 3개를 따로 갖습니다. corner[i] = 이 정점이 나뉘기 전 원래 정점 번호(웨이트 계산용) */
export interface FlatMesh { mesh: Mesh; colors: Float32Array; corner: Uint32Array }

const isFingerBone = (n: string) => FINGERS.some((f) => n.includes(f)) && /(Proximal|Intermediate|Distal)$/.test(n);

// ---------------------------------------------------------------- 조각 방식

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

/** 부품 크기에 따라 단면 각 수를 고릅니다. 손가락은 4각, 팔다리·몸통은 6~8각 */
function sidesFor(p: Part): number {
  if (isFingerBone(p.bone)) return 4;
  const r = p.shape === 'ellipsoid' ? Math.max(p.size[0], p.size[2]) : p.shape === 'roundBox' ? Math.max(p.size[0], p.size[2]) : Math.max(p.size[1], p.size[2] ?? 0);
  return r > 0.07 ? 8 : r > 0.012 ? 6 : 4;
}

/** 조각 방식: 부품마다 낮은 다각형을 만들고 그 본에 100% 붙입니다. */
export function buildPieces(parts: Part[], boneNames: string[]): { flat: FlatMesh; skin: SkinData; partOfFace: Int32Array } {
  const boneIdx = new Map(boneNames.map((n, i) => [n, i]));
  const P: number[] = [];
  const C: number[] = [];
  const J: number[] = [];
  const pf: number[] = [];
  const pps = prepareParts(parts);
  pps.forEach((pp, pi) => {
    const p = pp.part;
    const { pos, tri } = pieceLocal(p, sidesFor(p));
    const world = pos.map((q) => v3.add(p.position, mat3MulVec(pp.rot, q)));
    const bone = boneIdx.get(p.bone);
    if (bone === undefined) throw new Error(`부품 ${p.id}의 본 ${p.bone}이 뼈대에 없습니다.`);
    for (let t = 0; t < tri.length; t += 3) {
      for (let k = 0; k < 3; k++) { P.push(...world[tri[t + k]]); C.push(...p.color); J.push(bone); }
      pf.push(pi);
    }
  });
  const positions = Float32Array.from(P);
  const nV = positions.length / 3;
  const indices = new Uint32Array(nV).map((_, i) => i);
  const joints = new Uint16Array(nV * 4);
  const weights = new Float32Array(nV * 4);
  for (let i = 0; i < nV; i++) { joints[i * 4] = J[i]; weights[i * 4] = 1; }
  const mesh: Mesh = { positions, indices, normals: flatNormals(positions) };
  return { flat: { mesh, colors: Float32Array.from(C), corner: indices.slice() }, skin: { joints, weights }, partOfFace: Int32Array.from(pf) };
}

// ---------------------------------------------------------------- 이은 방식

export interface JoinedOptions {
  targetTriangles?: number;
  /** 이음매(웨이트가 섞이는 곳) 정점의 덜 줄이기 배율 */
  jointImportance?: number;
  /** 손가락 정점의 덜 줄이기 배율 */
  fingerImportance?: number;
}

export const JOINED_DEFAULTS = { targetTriangles: 3000, jointImportance: 4, fingerImportance: 6 };

/** 이은 방식의 공유 정점 메시(아직 나누기 전). 웨이트는 이 정점에서 구한 뒤 나눈 정점에 그대로 복사합니다. */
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

