// 생성 메시(이미지 → 3D 생성 모델이 만든 GLB)를 Rigsmith 사람형으로 리깅합니다.
//  1. 읽기: 아무 glTF GLB의 첫 메시(위치·인덱스·UV·색 텍스처). 노드 변환을 적용합니다.
//  2. 정리: 겹친 정점 붙이기, 텍스처 색을 정점색으로.
//  3. 다시 뽑기: 생성 메시는 속이 빈 두 겹이거나 틈이 있기 쉬워, 격자에서 바깥 공기를 채우고 공기가 못 간 곳을 몸으로 봐
//     꽉 찬 한 겹을 서피스 네츠로 다시 뽑고 QEM으로 줄입니다. 키를 맞추고 발을 바닥에, 가운데를 원점에 둡니다.
//  4. 뼈대 맞추기: 메시의 손끝 폭과 팔 높이로 사람형 팔 길이·목/상체 길이를 맞춥니다(키는 그대로).
//  5. 웨이트 옮기기: 정점마다 도형 대리 몸(SDF)의 웨이트를 가져옵니다. 손가락이 붙어 나온 메시는 네 손가락을 손으로 모읍니다.
// 3단계까지의 결과("원본 메시")를 파일로 고정해 설계 JSON이 가리키게 하면, 같은 설계 = 같은 GLB가 됩니다.
import type { CreatureBuild, Params } from './creature.ts';
import { countComponents, decimate } from './decimate.ts';
import { type HumanoidParams, withHeight } from './humanoid.ts';
import { type Mesh, computeNormals, meshVolume } from './mesh.ts';
import { prepareParts } from './parts.ts';
import type { SkinData } from './skinning.ts';
import { buildCreature } from './templates/index.ts';
import { MAX_INFLUENCES, type VertexWeights, applyJointHelpers, helperTriples, lineageTable, prepareWeights, weightsAt } from './weights.ts';
import { readGlb } from './glb.ts';
import type { Colors } from './creature.ts';

export interface RawMesh { positions: Float32Array; indices: Uint32Array; uv: Float32Array | null; image: { bytes: Uint8Array; mime: string } | null; /** 정점색(COLOR_0, 선형 rgb). 텍스처가 없을 때 씁니다. */ colors?: Float32Array | null; /** 재질 기본색(선형 rgb) */ baseColor?: number[] | null }
export interface Texture { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }

type M4 = number[];
const mul4 = (a: M4, b: M4): M4 => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
function nodeMatrix(n: Record<string, any>): M4 {
  if (n.matrix) return n.matrix;
  const t = n.translation ?? [0, 0, 0], q = n.rotation ?? [0, 0, 0, 1], s = n.scale ?? [1, 1, 1];
  const [x, y, z, w] = q;
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1];
  for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) r[c * 4 + k] *= s[c];
  r[12] = t[0]; r[13] = t[1]; r[14] = t[2];
  return r;
}

/** 아무 GLB의 첫 메시 프리미티브를 읽습니다(노드 변환 적용). */
export function parseGltfMesh(bytes: Uint8Array): RawMesh {
  const { json, bin } = readGlb(bytes);
  if (!json.meshes?.length) throw new Error('GLB에 메시가 없습니다.');
  const prim = json.meshes[0].primitives[0];
  const read = (ai: number): { data: Float64Array; comps: number } => {
    const a = json.accessors[ai];
    const bv = json.bufferViews[a.bufferView];
    const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as string] ?? 1;
    const size = { 5126: 4, 5125: 4, 5123: 2, 5121: 1, 5122: 2, 5120: 1 }[a.componentType as number] ?? 4;
    const stride = bv.byteStride ?? comps * size;
    const dv = new DataView(bin.buffer, bin.byteOffset + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0));
    const out = new Float64Array(a.count * comps);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < comps; c++) {
      const o = i * stride + c * size;
      out[i * comps + c] = a.componentType === 5126 ? dv.getFloat32(o, true) : a.componentType === 5125 ? dv.getUint32(o, true) : a.componentType === 5123 ? dv.getUint16(o, true) : a.componentType === 5121 ? dv.getUint8(o) : a.componentType === 5122 ? dv.getInt16(o, true) : dv.getInt8(o);
    }
    if (a.normalized && a.componentType !== 5126) { const mx = { 5123: 65535, 5121: 255, 5122: 32767, 5120: 127 }[a.componentType as number] ?? 1; for (let i = 0; i < out.length; i++) out[i] /= mx; }
    return { data: out, comps };
  };
  const pos = read(prim.attributes.POSITION).data;
  const nV = pos.length / 3;
  const indices = prim.indices !== undefined ? Uint32Array.from(read(prim.indices).data) : Uint32Array.from({ length: nV }, (_, i) => i);
  // 메시를 가리키는 노드의 월드 변환
  let world: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const nodes: Record<string, any>[] = json.nodes ?? [];
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c: number) => parent.set(c, i)));
  const mi = nodes.findIndex((n) => n.mesh === 0);
  for (let i = mi; i >= 0; i = parent.get(i) ?? -1) world = mul4(nodeMatrix(nodes[i]), world);
  const positions = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    positions[i * 3] = world[0] * x + world[4] * y + world[8] * z + world[12];
    positions[i * 3 + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
    positions[i * 3 + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
  }
  const uv = prim.attributes.TEXCOORD_0 !== undefined ? Float32Array.from(read(prim.attributes.TEXCOORD_0).data) : null;
  let image: RawMesh['image'] = null;
  const tex = json.materials?.[prim.material ?? 0]?.pbrMetallicRoughness?.baseColorTexture?.index;
  if (tex !== undefined) {
    const img = json.images?.[json.textures?.[tex]?.source];
    if (img?.bufferView !== undefined) {
      const bv = json.bufferViews[img.bufferView];
      image = { bytes: bin.slice(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength), mime: img.mimeType ?? 'image/png' };
    }
  }
  let colors: Float32Array | null = null;
  if (prim.attributes.COLOR_0 !== undefined) {
    const c = read(prim.attributes.COLOR_0);
    colors = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) for (let k = 0; k < 3; k++) colors[i * 3 + k] = c.data[i * c.comps + k];
  }
  const bc = json.materials?.[prim.material ?? 0]?.pbrMetallicRoughness?.baseColorFactor;
  return { positions, indices, uv, image, colors, baseColor: Array.isArray(bc) ? bc.slice(0, 3) : null };
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lin2srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** 겹친 정점을 붙이고(텍스처 이음매에서 갈라진 정점), 텍스처 색을 정점마다 평균해 선형 rgb로 둡니다. */
export function weldWithColors(raw: RawMesh, tex: Texture | null): { positions: Float32Array; indices: Uint32Array; colors: Float32Array } {
  const n = raw.positions.length / 3;
  const map = new Int32Array(n);
  const keyOf = new Map<string, number>();
  const pos: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(raw.positions[i * 3] * 1e6)},${Math.round(raw.positions[i * 3 + 1] * 1e6)},${Math.round(raw.positions[i * 3 + 2] * 1e6)}`;
    let v = keyOf.get(k);
    if (v === undefined) { v = pos.length / 3; keyOf.set(k, v); pos.push(raw.positions[i * 3], raw.positions[i * 3 + 1], raw.positions[i * 3 + 2]); }
    map[i] = v;
  }
  const m = pos.length / 3;
  const acc = new Float64Array(m * 4);
  for (let i = 0; i < n; i++) {
    let r = 0.6, g = 0.6, b = 0.6;
    if (raw.colors && !(tex && raw.uv)) { r = lin2srgb(raw.colors[i * 3]); g = lin2srgb(raw.colors[i * 3 + 1]); b = lin2srgb(raw.colors[i * 3 + 2]); }
    else if (raw.baseColor && !(tex && raw.uv)) { r = lin2srgb(raw.baseColor[0]); g = lin2srgb(raw.baseColor[1]); b = lin2srgb(raw.baseColor[2]); }
    if (tex && raw.uv) {
      // glTF UV: (0,0)이 그림 왼쪽 위
      const x = Math.min(tex.width - 1, Math.max(0, Math.floor(raw.uv[i * 2] * tex.width)));
      const y = Math.min(tex.height - 1, Math.max(0, Math.floor(raw.uv[i * 2 + 1] * tex.height)));
      const o = (y * tex.width + x) * 4;
      r = tex.rgba[o] / 255; g = tex.rgba[o + 1] / 255; b = tex.rgba[o + 2] / 255;
    }
    const v = map[i];
    acc[v * 4] += r; acc[v * 4 + 1] += g; acc[v * 4 + 2] += b; acc[v * 4 + 3] += 1;
  }
  const colors = new Float32Array(m * 3);
  for (let v = 0; v < m; v++) for (let c = 0; c < 3; c++) colors[v * 3 + c] = toLinear(acc[v * 4 + c] / Math.max(1, acc[v * 4 + 3]));
  const indices = new Uint32Array(raw.indices.length);
  for (let i = 0; i < raw.indices.length; i++) indices[i] = map[raw.indices[i]];
  return { positions: Float32Array.from(pos), indices, colors };
}

/** close: 표면에 난 구멍을 메우는 칸 수. 표면을 이만큼 두껍게 한 뒤 공기를 채우고, 공기를 같은 만큼 다시 넓힙니다(닫기). */
export interface SolidifyOptions { height: number; cell: number; targetTriangles: number; close: number; /** 주면 키 대신 가장 긴 쪽을 이 길이(m)로 맞춥니다(비사람형). */ size?: number }
export const SOLIDIFY_DEFAULTS: SolidifyOptions = { height: 1.75, cell: 0.004, targetTriangles: 40000, close: 2 };

/**
 * 꽉 찬 한 겹으로 다시 뽑습니다. +Y가 위, 앞이 +Z인 메시를 받습니다.
 * 키를 height로 맞추고 발을 y = 0, 가로 가운데를 원점에 둡니다.
 */
export function solidify(src: { positions: Float32Array; indices: Uint32Array; colors: Float32Array }, opt: SolidifyOptions = SOLIDIFY_DEFAULTS): { mesh: Mesh; colors: Float32Array; rawTriangles: number; grid: number[] } {
  const nV = src.positions.length / 3;
  const P = new Float32Array(src.positions);
  let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < nV; i++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], P[i * 3 + a]); hi[a] = Math.max(hi[a], P[i * 3 + a]); }
  const s = opt.size ? opt.size / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : opt.height / (hi[1] - lo[1]);
  const cx = (lo[0] + hi[0]) / 2, cz = (lo[2] + hi[2]) / 2;
  for (let i = 0; i < nV; i++) { P[i * 3] = (P[i * 3] - cx) * s; P[i * 3 + 1] = (P[i * 3 + 1] - lo[1]) * s; P[i * 3 + 2] = (P[i * 3 + 2] - cz) * s; }
  lo = [1e9, 1e9, 1e9]; hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < nV; i++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], P[i * 3 + a]); hi[a] = Math.max(hi[a], P[i * 3 + a]); }
  const h = opt.cell, pad = 3;
  const o = lo.map((x) => x - pad * h);
  const N = [0, 1, 2].map((a) => Math.ceil((hi[a] - lo[a]) / h) + 2 * pad + 1);
  const at = (x: number, y: number, z: number) => x + N[0] * (y + N[1] * z);
  const total = N[0] * N[1] * N[2];
  const surf = new Uint8Array(total);
  const I = src.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, d = I[t + 2] * 3;
    const len = Math.max(Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]), Math.hypot(P[d] - P[a], P[d + 1] - P[a + 1], P[d + 2] - P[a + 2]), Math.hypot(P[d] - P[b], P[d + 1] - P[b + 1], P[d + 2] - P[b + 2]));
    const k = Math.max(1, Math.ceil(len / (0.5 * h)));
    for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
      const u = i / k, v = j / k;
      const px = P[a] + (P[b] - P[a]) * u + (P[d] - P[a]) * v, py = P[a + 1] + (P[b + 1] - P[a + 1]) * u + (P[d + 1] - P[a + 1]) * v, pz = P[a + 2] + (P[b + 2] - P[a + 2]) * u + (P[d + 2] - P[a + 2]) * v;
      surf[at(Math.floor((px - o[0]) / h), Math.floor((py - o[1]) / h), Math.floor((pz - o[2]) / h))] = 1;
    }
  }
  const NX = N[0], NXY = N[0] * N[1];
  const queue = new Int32Array(total);
  let qh = 0, qt = 0;
  // 구멍 메우기 1: 표면을 close칸만큼 두껍게(6방향으로 한 칸씩)
  const close = Math.max(0, Math.round(opt.close ?? 0));
  const orig = close ? surf.slice() : surf; // 원래 표면 칸(되돌릴 때 여기서 멈춤)
  for (let r = 0; r < close; r++) {
    const add: number[] = [];
    for (let c = 0; c < total; c++) if (surf[c] === 1) for (const d of [1, -1, NX, -NX, NXY, -NXY]) { const n = c + d; if (n >= 0 && n < total && surf[n] === 0) add.push(n); }
    for (const n of add) surf[n] = 1;
  }
  // 바깥 공기 채우기: 0 = 몸, 1 = 표면 칸, 2 = 공기
  const state = surf;
  state[0] = 2; queue[qt++] = 0;
  while (qh < qt) {
    const c = queue[qh++];
    const x = c % NX, y = Math.floor(c / NX) % N[1], z = Math.floor(c / NXY);
    if (x > 0 && state[c - 1] === 0) { state[c - 1] = 2; queue[qt++] = c - 1; }
    if (x < NX - 1 && state[c + 1] === 0) { state[c + 1] = 2; queue[qt++] = c + 1; }
    if (y > 0 && state[c - NX] === 0) { state[c - NX] = 2; queue[qt++] = c - NX; }
    if (y < N[1] - 1 && state[c + NX] === 0) { state[c + NX] = 2; queue[qt++] = c + NX; }
    if (z > 0 && state[c - NXY] === 0) { state[c - NXY] = 2; queue[qt++] = c - NXY; }
    if (z < N[2] - 1 && state[c + NXY] === 0) { state[c + NXY] = 2; queue[qt++] = c + NXY; }
  }
  // 구멍 메우기 2: 두껍게 한 만큼 공기를 다시 넓힙니다(원래 표면 자리로 되돌림)
  for (let r = 0; r < close; r++) {
    const add: number[] = [];
    for (let c = 0; c < total; c++) if (state[c] === 2) for (const d of [1, -1, NX, -NX, NXY, -NXY]) { const n = c + d; if (n >= 0 && n < total && state[n] === 1 && orig[n] === 0) add.push(n); }
    for (const n of add) state[n] = 2;
  }
  // 두껍게 해서 표면 칸이 된 곳 중 공기로 돌아가지 않은 곳은 몸입니다(원래 표면 칸만 표면으로 남김).
  if (close) for (let c = 0; c < total; c++) if (state[c] === 1 && orig[c] === 0) state[c] = 0;
  // 값: 공기 +1, 표면 0, 몸 −1을 3×3×3로 흐린 값(필요할 때만 계산)
  const fv = (c: number) => (state[c] === 2 ? 1 : state[c] === 1 ? 0 : -1);
  const gCache = new Map<number, number>();
  const g = (x: number, y: number, z: number) => {
    const c = at(x, y, z);
    let v = gCache.get(c);
    if (v !== undefined) return v;
    let sum = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += fv(c + dx + dy * NX + dz * NXY);
    v = sum / 27;
    gCache.set(c, v);
    return v;
  };
  const pos: number[] = [];
  const cellV = new Map<number, number>();
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const vert = (x: number, y: number, z: number): number => {
    if (x < 1 || y < 1 || z < 1 || x >= N[0] - 3 || y >= N[1] - 3 || z >= N[2] - 3) return -1;
    const id = at(x, y, z);
    const got = cellV.get(id);
    if (got !== undefined) return got;
    const cv = corners.map((c) => g(x + c[0], y + c[1], z + c[2]));
    const inside = cv.filter((v) => v < 0).length;
    if (inside === 0 || inside === 8) { cellV.set(id, -1); return -1; }
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (const [a, b] of edges) {
      if ((cv[a] < 0) === (cv[b] < 0)) continue;
      const t = cv[a] / (cv[a] - cv[b]);
      sx += corners[a][0] + (corners[b][0] - corners[a][0]) * t; sy += corners[a][1] + (corners[b][1] - corners[a][1]) * t; sz += corners[a][2] + (corners[b][2] - corners[a][2]) * t; cnt++;
    }
    const v = pos.length / 3;
    pos.push(o[0] + (x + 0.5 + sx / cnt - 0.5) * h, o[1] + (y + sy / cnt) * h, o[2] + (z + sz / cnt) * h);
    cellV.set(id, v);
    return v;
  };
  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
  };
  // 표면 칸 근처만 돕니다(몸·공기 경계는 표면 칸 이웃에만 생김).
  const near = new Uint8Array(total);
  for (let c = 0; c < total; c++) if (state[c] === 1) {
    const x = c % NX, y = Math.floor(c / NX) % N[1], z = Math.floor(c / NXY);
    for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const X = x + dx, Y = y + dy, Z = z + dz;
      if (X >= 1 && Y >= 1 && Z >= 1 && X < N[0] - 3 && Y < N[1] - 3 && Z < N[2] - 3) near[at(X, Y, Z)] = 1;
    }
  }
  for (let c = 0; c < total; c++) {
    if (!near[c]) continue;
    const x = c % NX, y = Math.floor(c / NX) % N[1], z = Math.floor(c / NXY);
    const in0 = g(x, y, z) < 0;
    if (in0 !== (g(x + 1, y, z) < 0)) quad(vert(x, y - 1, z - 1), vert(x, y, z - 1), vert(x, y, z), vert(x, y - 1, z), !in0);
    if (in0 !== (g(x, y + 1, z) < 0)) quad(vert(x - 1, y, z - 1), vert(x - 1, y, z), vert(x, y, z), vert(x, y, z - 1), !in0);
    if (in0 !== (g(x, y, z + 1) < 0)) quad(vert(x - 1, y - 1, z), vert(x, y - 1, z), vert(x, y, z), vert(x - 1, y, z), !in0);
  }
  const raw: Mesh = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx), normals: new Float32Array(0) };
  raw.normals = computeNormals(raw.positions, raw.indices);
  const m = decimate(raw, { targetTriangles: opt.targetTriangles });
  // 색: 가까운 원래 정점(1cm 격자)
  const hk = (x: number, y: number, z: number) => `${Math.floor(x / 0.01)},${Math.floor(y / 0.01)},${Math.floor(z / 0.01)}`;
  const hash = new Map<string, number[]>();
  for (let i = 0; i < nV; i++) { const k = hk(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); let l = hash.get(k); if (!l) hash.set(k, (l = [])); l.push(i); }
  const colors = new Float32Array(m.positions.length).fill(0.6);
  for (let i = 0; i < m.positions.length / 3; i++) {
    const x = m.positions[i * 3], y = m.positions[i * 3 + 1], z = m.positions[i * 3 + 2];
    let best = -1, bd = Infinity;
    for (let r = 1; r <= 3 && best < 0; r++) for (let dz = -r; dz <= r; dz++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) for (const j of hash.get(hk(x + dx * 0.01, y + dy * 0.01, z + dz * 0.01)) ?? []) {
      const d = (P[j * 3] - x) ** 2 + (P[j * 3 + 1] - y) ** 2 + (P[j * 3 + 2] - z) ** 2;
      if (d < bd) { bd = d; best = j; }
    }
    if (best >= 0) colors.set([src.colors[best * 3], src.colors[best * 3 + 1], src.colors[best * 3 + 2]], i * 3);
  }
  return { mesh: m, colors, rawTriangles: idx.length / 3, grid: N };
}

export interface FitReport { meshTipX: number; meshArmY: number; proxyTipX: number; proxyArmY: number }

/** 메시의 손끝 폭(양팔 끝 x)과 팔 높이로 사람형 매개변수를 맞춥니다. 다리·키는 base 그대로입니다. */
export function fitHumanoid(mesh: Mesh, base: HumanoidParams, colors: Colors): { params: HumanoidParams; report: FitReport } {
  const P = mesh.positions, n = P.length / 3;
  let tip = 0;
  for (let i = 0; i < n; i++) tip = Math.max(tip, Math.abs(P[i * 3]));
  const ys: number[] = [];
  for (let i = 0; i < n; i++) { const ax = Math.abs(P[i * 3]); if (ax > 0.55 * tip && ax < 0.75 * tip) ys.push(P[i * 3 + 1]); }
  ys.sort((a, b) => a - b);
  const armY = ys.length ? ys[Math.floor(ys.length / 2)] : 0;
  const measure = (p: HumanoidParams) => {
    const b = buildCreature('humanoid', p as unknown as Params, [], colors, true);
    let t = 0;
    for (const x of b.skeleton.bones) if (/Distal$/.test(x.name) && !/Thumb/.test(x.name)) t = Math.max(t, Math.abs(x.tail[0]) + 0.006);
    return { tip: t, arm: b.skeleton.bones.find((x) => x.name === 'LeftLowerArm')!.head[1] };
  };
  let p: HumanoidParams = { ...base };
  const H = p.legLength + p.torsoLength + p.neckLength + p.headHeight;
  for (let it = 0; it < 3; it++) {
    const m = measure(p);
    p.armLength = Math.min(0.9, Math.max(0.25, p.armLength + (tip - m.tip)));
    // 사람형에는 어깨 처짐 값이 없어, 팔 높이는 목을 늘리고 상체를 줄여(또는 반대로) 맞춥니다. 키는 그대로입니다.
    if (armY > 0) {
      const neck = Math.min(0.25, Math.max(0.02, p.neckLength - (armY - m.arm)));
      p.torsoLength += p.neckLength - neck;
      p.neckLength = neck;
    }
    p = withHeight(p, H);
  }
  const m = measure(p);
  return { params: p, report: { meshTipX: tip, meshArmY: armY, proxyTipX: m.tip, proxyArmY: m.arm } };
}

export interface TransferResult { skin: SkinData; leaks: number; leakPairs: [string, number][]; folded: number }

/** 대리 몸(SDF 도형)의 웨이트를 메시 정점에 옮깁니다. foldFingers면 엄지 밖 네 손가락 웨이트를 손으로 모읍니다. */
export function transferWeights(mesh: Mesh, b: CreatureBuild, foldFingers: boolean): TransferResult {
  const names = b.skeleton.bones.map((x) => x.name);
  const pps = prepareParts(b.parts);
  const w = prepareWeights(pps, names, b.skeleton);
  const triples = b.helpers ? helperTriples(b.skeleton) : [];
  const handOf = names.map((nm) => {
    if (!foldFingers) return -1;
    const m = /^(Left|Right)(Index|Middle|Ring|Little)(Proximal|Intermediate|Distal)$/.exec(nm);
    return m ? names.indexOf(`${m[1]}Hand`) : -1;
  });
  const P = mesh.positions, n = P.length / 3;
  const joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4);
  const scratch = new Float64Array(pps.length);
  const same = lineageTable(b.skeleton);
  let folded = 0, leaks = 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const vw = weightsAt(w, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], scratch);
    const acc = new Map<number, number>();
    vw.bones.forEach((bn, k) => { const t = handOf[bn] >= 0 ? handOf[bn] : bn; if (t !== bn) folded++; acc.set(t, (acc.get(t) ?? 0) + vw.weights[k]); });
    const sorted = [...acc.entries()].sort((a, c) => c[1] - a[1] || a[0] - c[0]).slice(0, MAX_INFLUENCES);
    const sum = sorted.reduce((a, c) => a + c[1], 0);
    const owner = handOf[vw.ownerBone] >= 0 ? handOf[vw.ownerBone] : vw.ownerBone;
    let out: VertexWeights = { bones: sorted.map((x) => x[0]), weights: sorted.map((x) => x[1] / sum), ownerBone: owner };
    const leaked = out.bones.filter((bn, k) => out.weights[k] > 0.01 && !same(bn, owner));
    if (leaked.length) { leaks++; const key = `${names[owner]} 자리에 ${names[leaked[0]]}`; pairs.set(key, (pairs.get(key) ?? 0) + 1); }
    if (triples.length) out = applyJointHelpers(out, triples);
    for (let k = 0; k < 4; k++) { joints[i * 4 + k] = out.bones[k] ?? 0; weights[i * 4 + k] = out.weights[k] ?? 0; }
  }
  return { skin: { joints, weights }, leaks, leakPairs: [...pairs].sort((a, c) => c[1] - a[1]), folded };
}

/** 원본 메시(다시 뽑은 것) 요약 */
export function sourceStats(mesh: Mesh) {
  return { triangles: mesh.indices.length / 3, components: countComponents(mesh), volumeL: meshVolume(mesh.positions, mesh.indices) * 1000 };
}
