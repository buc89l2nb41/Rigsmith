// GLB 작성기. 메시 + 아마추어(본 노드) + 스킨 + 정점색 + 동작 클립 + extras를 한 파일에 담습니다.
// 바이트 순서까지 확정적입니다: 같은 입력이면 같은 파일 해시가 나옵니다(JSON 키 순서 고정, 숫자는 Float32로 저장).
import { type Quat, type Vec3, quatConj, quatMul, quatNorm, quatRotate, v3 } from './math.ts';
import type { Mesh } from './mesh.ts';
import type { Skeleton } from './skeleton.ts';
import type { SkinData } from './skinning.ts';

export interface ClipSample {
  name: string;
  /** 프레임 시간(초, 0부터) */
  times: number[];
  /** 프레임마다 본의 월드 회전(로컬 +Y가 본 방향)과 루트 머리 위치 */
  frames: { worldRot: Quat[]; rootHead: Vec3; heads?: Vec3[] }[];
  /** 위치도 움직이는 본(루트 말고). 예: 손끝·발목을 따라가는 IK 타깃 본. frames.heads가 있어야 합니다. */
  movingBones?: number[];
}

export interface GlbInput {
  name: string;
  skeleton: Skeleton;
  mesh: Mesh;
  skin: SkinData;
  colors: Float32Array; // 정점마다 rgb(선형)
  clips: ClipSample[];
  extras: Record<string, unknown>;
  /** 본 노드마다 붙일 extras(없으면 생략) */
  nodeExtras?: (Record<string, unknown> | undefined)[];
}

class Bin {
  private chunks: Uint8Array[] = [];
  length = 0;
  add(data: ArrayBufferView): { offset: number; length: number } {
    const pad = (4 - (this.length % 4)) % 4;
    if (pad) { this.chunks.push(new Uint8Array(pad)); this.length += pad; }
    const u8 = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const offset = this.length;
    this.chunks.push(u8.slice());
    this.length += u8.length;
    return { offset, length: u8.length };
  }
  bytes(): Uint8Array {
    const pad = (4 - (this.length % 4)) % 4;
    const out = new Uint8Array(this.length + pad);
    let o = 0;
    for (const c of this.chunks) { out.set(c, o); o += c.length; }
    return out;
  }
}

/** 바인드 자세에서 본의 로컬 변환(부모 기준) */
function localTRS(sk: Skeleton, i: number, parentIdx: number): { r: Quat; t: Vec3 } {
  const b = sk.bones[i];
  if (parentIdx < 0) return { r: b.rotation, t: b.head };
  const p = sk.bones[parentIdx];
  const pc = quatConj(p.rotation);
  return { r: quatNorm(quatMul(pc, b.rotation)), t: quatRotate(pc, v3.sub(b.head, p.head)) };
}

const f32 = (x: number) => Math.fround(x);

export function writeGlb(inp: GlbInput): Uint8Array {
  const sk = inp.skeleton;
  const nB = sk.bones.length;
  const idx = new Map(sk.bones.map((b, i) => [b.name, i]));
  const parents = sk.bones.map((b) => (b.parent === null ? -1 : idx.get(b.parent)!));
  const bin = new Bin();
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const addAccessor = (data: ArrayBufferView, componentType: number, count: number, type: string, target?: number, minmax?: { min: number[]; max: number[] }, normalized = false) => {
    const { offset, length } = bin.add(data);
    const bv: Record<string, unknown> = { buffer: 0, byteOffset: offset, byteLength: length };
    if (target) bv.target = target;
    bufferViews.push(bv);
    const acc: Record<string, unknown> = { bufferView: bufferViews.length - 1, componentType, count, type };
    if (normalized) acc.normalized = true;
    if (minmax) { acc.min = minmax.min.map(f32); acc.max = minmax.max.map(f32); }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const FLOAT = 5126, USHORT = 5123, UINT = 5125, ARRAY = 34962, ELEMENT = 34963;

  // 메시
  const nV = inp.mesh.positions.length / 3;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nV; i++) for (let a = 0; a < 3; a++) {
    const v = f32(inp.mesh.positions[i * 3 + a]);
    if (v < mn[a]) mn[a] = v;
    if (v > mx[a]) mx[a] = v;
  }
  const aPos = addAccessor(Float32Array.from(inp.mesh.positions), FLOAT, nV, 'VEC3', ARRAY, { min: mn, max: mx });
  const aNor = addAccessor(Float32Array.from(inp.mesh.normals), FLOAT, nV, 'VEC3', ARRAY);
  const aCol = addAccessor(Float32Array.from(inp.colors), FLOAT, nV, 'VEC3', ARRAY);
  const aJ = addAccessor(Uint16Array.from(inp.skin.joints), USHORT, nV, 'VEC4', ARRAY);
  const aW = addAccessor(Float32Array.from(inp.skin.weights), FLOAT, nV, 'VEC4', ARRAY);
  const aIdx = addAccessor(Uint32Array.from(inp.mesh.indices), UINT, inp.mesh.indices.length, 'SCALAR', ELEMENT);

  // 역 바인드 행렬: 월드 바인드 [R | h]의 역 = [Rᵀ | -Rᵀh], 열 우선
  const ibm = new Float32Array(nB * 16);
  sk.bones.forEach((b, i) => {
    const q = quatConj(b.rotation);
    const c0 = quatRotate(q, [1, 0, 0]), c1 = quatRotate(q, [0, 1, 0]), c2 = quatRotate(q, [0, 0, 1]);
    const t = v3.scale(quatRotate(q, b.head), -1);
    ibm.set([c0[0], c0[1], c0[2], 0, c1[0], c1[1], c1[2], 0, c2[0], c2[1], c2[2], 0, t[0], t[1], t[2], 1], i * 16);
  });
  const aIbm = addAccessor(ibm, FLOAT, nB, 'MAT4');

  // 노드: 0 = 장면 뿌리, 1..nB = 본, nB+1 = 메시
  const boneNode = (i: number) => 1 + i;
  const nodes: Record<string, unknown>[] = [];
  const rootChildren: number[] = [];
  const children: number[][] = sk.bones.map(() => []);
  parents.forEach((p, i) => (p < 0 ? rootChildren.push(boneNode(i)) : children[p].push(boneNode(i))));
  nodes.push({ name: inp.name, children: [...rootChildren, nB + 1] });
  sk.bones.forEach((b, i) => {
    const { r, t } = localTRS(sk, i, parents[i]);
    const n: Record<string, unknown> = { name: b.name, rotation: r.map(f32), translation: t.map(f32) };
    if (children[i].length) n.children = children[i];
    const ex = inp.nodeExtras?.[i];
    if (ex) n.extras = ex;
    nodes.push(n);
  });
  nodes.push({ name: `${inp.name}_Mesh`, mesh: 0, skin: 0 });

  // 동작 클립
  const animations: Record<string, unknown>[] = [];
  for (const clip of inp.clips) {
    const aTime = addAccessor(Float32Array.from(clip.times), FLOAT, clip.times.length, 'SCALAR', undefined, { min: [clip.times[0]], max: [clip.times[clip.times.length - 1]] });
    const samplers: Record<string, unknown>[] = [];
    const channels: Record<string, unknown>[] = [];
    for (let i = 0; i < nB; i++) {
      const rot = new Float32Array(clip.times.length * 4);
      let prev: Quat | null = null;
      clip.frames.forEach((fr, k) => {
        const p = parents[i];
        let lq = p < 0 ? fr.worldRot[i] : quatNorm(quatMul(quatConj(fr.worldRot[p]), fr.worldRot[i]));
        // 이웃 프레임과 같은 반구로 맞춰 보간이 뒤집히지 않게 합니다.
        if (prev && prev[0] * lq[0] + prev[1] * lq[1] + prev[2] * lq[2] + prev[3] * lq[3] < 0) lq = [-lq[0], -lq[1], -lq[2], -lq[3]];
        prev = lq;
        rot.set(lq, k * 4);
      });
      samplers.push({ input: aTime, output: addAccessor(rot, FLOAT, clip.times.length, 'VEC4'), interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: boneNode(i), path: 'rotation' } });
      if (parents[i] >= 0 && clip.movingBones?.includes(i)) {
        // 부모 기준 로컬 위치 = 부모 월드 회전⁻¹ (머리 − 부모 머리)
        const p = parents[i];
        const tr = new Float32Array(clip.times.length * 3);
        clip.frames.forEach((fr, k) => {
          const ph = p === parents.findIndex((x) => x < 0) ? fr.rootHead : fr.heads![p];
          tr.set(quatRotate(quatConj(fr.worldRot[p]), v3.sub(fr.heads![i], ph)), k * 3);
        });
        samplers.push({ input: aTime, output: addAccessor(tr, FLOAT, clip.times.length, 'VEC3'), interpolation: 'LINEAR' });
        channels.push({ sampler: samplers.length - 1, target: { node: boneNode(i), path: 'translation' } });
      }
      if (parents[i] < 0) {
        const tr = new Float32Array(clip.times.length * 3);
        clip.frames.forEach((fr, k) => tr.set(fr.rootHead, k * 3));
        samplers.push({ input: aTime, output: addAccessor(tr, FLOAT, clip.times.length, 'VEC3'), interpolation: 'LINEAR' });
        channels.push({ sampler: samplers.length - 1, target: { node: boneNode(i), path: 'translation' } });
      }
    }
    animations.push({ name: clip.name, channels, samplers });
  }

  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'Rigsmith' },
    extras: inp.extras,
    scene: 0,
    scenes: [{ name: inp.name, nodes: [0] }],
    nodes,
    meshes: [{
      name: inp.name,
      primitives: [{ attributes: { POSITION: aPos, NORMAL: aNor, COLOR_0: aCol, JOINTS_0: aJ, WEIGHTS_0: aW }, indices: aIdx, material: 0 }],
    }],
    materials: [{ name: 'clay', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    skins: [{ name: `${inp.name}_Skin`, inverseBindMatrices: aIbm, skeleton: boneNode(0), joints: sk.bones.map((_, i) => boneNode(i)) }],
    animations,
    accessors,
    bufferViews,
    buffers: [{ byteLength: 0 }],
  };
  const binBytes = bin.bytes();
  (json.buffers as { byteLength: number }[])[0].byteLength = binBytes.length;
  let jsonText = JSON.stringify(json, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.fround(v) : v));
  while (jsonText.length % 4) jsonText += ' ';
  const jsonBytes = new TextEncoder().encode(jsonText);
  // JSON은 UTF-8 바이트 길이로 다시 맞춥니다(한글 등).
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jb = new Uint8Array(jsonBytes.length + jsonPad).fill(0x20);
  jb.set(jsonBytes);
  const total = 12 + 8 + jb.length + 8 + binBytes.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jb, 20);
  dv.setUint32(20 + jb.length, binBytes.length, true);
  dv.setUint32(24 + jb.length, 0x004e4942, true); // 'BIN\0'
  out.set(binBytes, 28 + jb.length);
  return out;
}

/** GLB를 읽어 JSON과 BIN을 돌려줍니다(검사용). */
export function readGlb(bytes: Uint8Array): { json: Record<string, any>; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('GLB가 아닙니다.');
  const jl = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl)));
  const bl = dv.getUint32(20 + jl, true);
  return { json, bin: bytes.subarray(28 + jl, 28 + jl + bl) };
}

/**
 * 뼈대 없는 메시 GLB(위치·법선·정점색·인덱스). 생성 메시를 다시 뽑아 고정해 둔 "원본 메시" 파일에 씁니다.
 * 같은 입력이면 같은 바이트입니다.
 */
export function writeStaticGlb(name: string, mesh: Mesh, colors: Float32Array, extras: Record<string, unknown> = {}): Uint8Array {
  const sk: Skeleton = { bones: [{ name: 'Root', parent: null, head: [0, 0, 0], tail: [0, 1, 0], rotation: [0, 0, 0, 1] }] };
  const n = mesh.positions.length / 3;
  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) weights[i * 4] = 1;
  return writeGlb({ name, skeleton: sk, mesh, skin: { joints, weights }, colors, clips: [], extras });
}

/** GLB의 첫 메시에서 위치·정점색·인덱스를 읽습니다(우리가 쓴 GLB용: 인덱스 uint32, 색 float VEC3). */
export function readStaticGlb(bytes: Uint8Array): { positions: Float32Array; colors: Float32Array; indices: Uint32Array; extras: Record<string, any> } {
  const { json, bin } = readGlb(bytes);
  const prim = json.meshes[0].primitives[0];
  const view = (acc: number, Arr: Float32ArrayConstructor | Uint32ArrayConstructor) => {
    const a = json.accessors[acc];
    const bv = json.bufferViews[a.bufferView];
    const n = a.count * (a.type === 'VEC3' ? 3 : a.type === 'VEC4' ? 4 : 1);
    return new Arr(bin.slice(bv.byteOffset, bv.byteOffset + n * 4).buffer as ArrayBuffer);
  };
  return {
    positions: view(prim.attributes.POSITION, Float32Array) as Float32Array,
    colors: prim.attributes.COLOR_0 !== undefined ? view(prim.attributes.COLOR_0, Float32Array) as Float32Array : new Float32Array(json.accessors[prim.attributes.POSITION].count * 3).fill(0.7),
    indices: view(prim.indices, Uint32Array) as Uint32Array,
    extras: json.extras ?? {},
  };
}
