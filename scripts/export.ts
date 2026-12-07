// 내보내기 + 검사. 기본 사람형과 심은 본 예시를 out/에 GLB 두 판(보조 본 있음·없음)씩 냅니다.
// 사람형: 클레이 3가지 + 로우폴리(부품별·한 덩어리) 2가지 체형. 비사람형 틀 5가지는 클레이로, 문어는 조각으로도. 문제가 하나라도 있으면 종료 코드 1입니다.
// 검사: GLB를 다시 읽어 웨이트 합·본 번호·클립 수를 보고, 같은 입력으로 두 번 내보내 해시를 비교합니다.
// 메시 손가락 틈: 이웃 손가락 가운데를 잇는 선분이 메시 표면을 몇 번 지나는지 셉니다(2번 이상이면 틈이 있음).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_BODIES, EXAMPLE_PLANTS } from '../src/core/examples.ts';
import { exportCreature } from '../src/core/export.ts';
import type { Params, TemplateId } from '../src/core/creature.ts';
import { buildCreature, defaultParams, templateOf } from '../src/core/templates/index.ts';
import { colorsOf, defaultDesign } from '../src/core/design.ts';
import { readGlb } from '../src/core/glb.ts';
import { DEFAULT_HUMANOID, FINGERS, type HumanoidParams } from '../src/core/humanoid.ts';
import { type Vec3, v3 } from '../src/core/math.ts';
import type { Mesh } from '../src/core/mesh.ts';
import type { PlantSpec } from '../src/core/planted.ts';
import type { Style } from '../src/core/lowpoly.ts';

const OUT = join(process.cwd(), 'out');
const CASES: { name: string; template?: TemplateId; params: Partial<HumanoidParams> | Params; planted: PlantSpec[]; style?: Style }[] = [
  { name: 'Humanoid', params: {}, planted: [] },
  { name: 'HumanoidPlanted', params: {}, planted: EXAMPLE_PLANTS },
  { name: 'Stocky', params: EXAMPLE_BODIES[1].params, planted: [] },
  { name: 'PiecesPlanted', params: {}, planted: EXAMPLE_PLANTS, style: 'lowpolyPieces' },
  { name: 'PiecesStocky', params: EXAMPLE_BODIES[1].params, planted: [], style: 'lowpolyPieces' },
  { name: 'JoinedPlanted', params: {}, planted: EXAMPLE_PLANTS, style: 'lowpolyJoined' },
  { name: 'JoinedStocky', params: EXAMPLE_BODIES[1].params, planted: [], style: 'lowpolyJoined' },
  { name: 'Snake', template: 'chain', params: {}, planted: [] },
  { name: 'Tentacle', template: 'chain', params: { upright: 1, headSize: 0, length: 1.2, radius: 0.06 }, planted: [] },
  { name: 'Octopus', template: 'radial', params: {}, planted: [] },
  { name: 'OctopusPieces', template: 'radial', params: {}, planted: [], style: 'lowpolyPieces' },
  { name: 'Starfish', template: 'radial', params: { arms: 5, mantleHeight: 0, armLength: 0.25, armRadius: 0.035, bodyRadius: 0.09, droop: 0, armSegments: 4 }, planted: [] },
  { name: 'Spider', template: 'legs', params: {}, planted: [] },
  { name: 'Dog', template: 'legs', params: { legPairs: 2, legSegments: 3, legStyle: 1, legLength: 0.5, legRadius: 0.03, bodyLength: 0.6, bodyRadius: 0.14, rideHeight: 0.75, abdomen: 0, headSize: 0.9 }, planted: [] },
  { name: 'Fish', template: 'spineWave', params: {}, planted: [] },
  { name: 'Antler', template: 'branch', params: {}, planted: [] },
];
let failed = 0;

function segmentCrossings(mesh: Mesh, a: Vec3, b: Vec3): number {
  const P = mesh.positions, I = mesh.indices;
  const d = v3.sub(b, a);
  const lo = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
  const hi = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  let n = 0;
  for (let t = 0; t < I.length; t += 3) {
    const p0: Vec3 = [P[I[t] * 3], P[I[t] * 3 + 1], P[I[t] * 3 + 2]];
    const p1: Vec3 = [P[I[t + 1] * 3], P[I[t + 1] * 3 + 1], P[I[t + 1] * 3 + 2]];
    const p2: Vec3 = [P[I[t + 2] * 3], P[I[t + 2] * 3 + 1], P[I[t + 2] * 3 + 2]];
    let skip = false;
    for (let k = 0; k < 3; k++) if (Math.max(p0[k], p1[k], p2[k]) < lo[k] || Math.min(p0[k], p1[k], p2[k]) > hi[k]) skip = true;
    if (skip) continue;
    const e1 = v3.sub(p1, p0), e2 = v3.sub(p2, p0);
    const h = v3.cross(d, e2);
    const det = v3.dot(e1, h);
    if (Math.abs(det) < 1e-14) continue;
    const s = v3.sub(a, p0);
    const u = v3.dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q = v3.cross(s, e1);
    const vv = v3.dot(d, q) / det;
    if (vv < 0 || u + vv > 1) continue;
    const tt = v3.dot(e2, q) / det;
    if (tt >= 0 && tt <= 1) n++;
  }
  return n;
}

function verifyGlb(bytes: Uint8Array) {
  const { json, bin } = readGlb(bytes);
  const prim = json.meshes[0].primitives[0];
  const acc = (i: number) => json.accessors[i];
  const view = (i: number) => json.bufferViews[acc(i).bufferView];
  const nV = acc(prim.attributes.POSITION).count;
  const jv = view(prim.attributes.JOINTS_0), wv = view(prim.attributes.WEIGHTS_0);
  const joints = new Uint16Array(bin.buffer.slice(bin.byteOffset + jv.byteOffset, bin.byteOffset + jv.byteOffset + jv.byteLength));
  const weights = new Float32Array(bin.buffer.slice(bin.byteOffset + wv.byteOffset, bin.byteOffset + wv.byteOffset + wv.byteLength));
  const nJ = json.skins[0].joints.length;
  let badSum = 0, zero = 0, badJoint = 0, maxErr = 0;
  for (let i = 0; i < nV; i++) {
    let s = 0;
    for (let k = 0; k < 4; k++) { s += weights[i * 4 + k]; if (weights[i * 4 + k] > 0 && joints[i * 4 + k] >= nJ) badJoint++; }
    if (s === 0) zero++;
    maxErr = Math.max(maxErr, Math.abs(s - 1));
    if (Math.abs(s - 1) > 1e-5) badSum++;
  }
  return {
    vertices: nV,
    triangles: acc(prim.indices).count / 3,
    joints: nJ,
    animations: json.animations.map((a: { name: string; channels: unknown[] }) => `${a.name}(${a.channels.length}ch)`).join(', '),
    badSum, zero, badJoint, maxErr,
  };
}

mkdirSync(OUT, { recursive: true });
const lines: string[] = [];
lines.push(`# 내보내기 검사\n\n- 날짜: ${new Date().toISOString()}\n`);
lines.push('| 설계 | 판 | 파일 | 크기 | 본 | 정점 | 삼각형 | 웨이트 합≠1 | 웨이트 0 | 잘못된 본 번호 | 클립 | 해시(2회) |');
lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|');
const meshLines: string[] = [];
for (const c of CASES) {
  const template = c.template ?? 'humanoid';
  const p = { ...(template === 'humanoid' ? DEFAULT_HUMANOID : defaultParams(templateOf(template))), ...c.params } as unknown as Params;
  const colors = colorsOf(defaultDesign('X', template));
  const bad = templateOf(template).validate?.(p) ?? [];
  if (bad.length) { console.error(`${c.name}: ${bad.join(' ')}`); failed++; continue; }
  const input = { template, params: p, plants: c.planted, colors, style: c.style };
  const r1 = exportCreature(input, c.name);
  const r2 = exportCreature(input, c.name);
  // 메시 손가락 틈(사람형만)
  let fused = 0, pairs = 0;
  if (template === 'humanoid') {
    const sk = buildCreature('humanoid', p, c.planted, colors).skeleton;
    const byName = new Map(sk.bones.map((b) => [b.name, b]));
    const mid = (n: string): Vec3 => v3.scale(v3.add(byName.get(n)!.head, byName.get(n)!.tail), 0.5);
    for (const side of ['Left', 'Right']) for (let i = 1; i < FINGERS.length - 1; i++) for (const ph of ['Proximal', 'Intermediate', 'Distal']) {
      pairs++;
      if (segmentCrossings(r1.mesh, mid(`${side}${FINGERS[i]}${ph}`), mid(`${side}${FINGERS[i + 1]}${ph}`)) < 2) fused++;
    }
  }
  // 부품별 방식은 부품마다 떨어진 조각이 정상입니다.
  if (fused || (c.style !== 'lowpolyPieces' && r1.components !== 1)) failed++;
  meshLines.push(`| ${c.name} | ${template} · ${r1.style} | ${r1.massKg.toFixed(2)}kg | ${(r1.cell * 1000).toFixed(1)}mm | ${r1.rawTriangles.toLocaleString()} | ${(r1.mesh.indices.length / 3).toLocaleString()} | ${r1.components} | ${(r1.volumeM3 * 1000).toFixed(1)}L | ${pairs ? `${pairs - fused}/${pairs}` : '—'} | ${Object.entries(r1.timings).map(([k, v]) => `${k} ${v.toFixed(1)}s`).join(', ')} |`);
  for (let v = 0; v < r1.variants.length; v++) {
    const a = r1.variants[v], b = r2.variants[v];
    writeFileSync(join(OUT, a.fileName), a.glb);
    const ha = createHash('sha256').update(a.glb).digest('hex').slice(0, 16);
    const hb = createHash('sha256').update(b.glb).digest('hex').slice(0, 16);
    const ver = verifyGlb(a.glb);
    if (ver.badSum || ver.zero || ver.badJoint || ha !== hb) failed++;
    lines.push(`| ${c.name} | ${a.helpers ? '보조 본 있음' : '보조 본 없음'} | ${a.fileName} | ${(a.glb.length / 1024).toFixed(0)}KB | ${ver.joints} | ${ver.vertices.toLocaleString()} | ${ver.triangles.toLocaleString()} | ${ver.badSum} | ${ver.zero} | ${ver.badJoint} | ${ver.animations} | ${ha}${ha === hb ? ' (같음)' : ` / ${hb} (다름!)`} |`);
  }
}
lines.push('\n## 메시\n');
lines.push('| 설계 | 틀 · 스타일 | 질량 | 격자 | 뽑은 삼각형 | 줄인 삼각형 | 덩어리 | 부피 | 손가락 틈 있음(선분) | 시간 |');
lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---|');
lines.push(...meshLines);
lines.push('', '부품별 방식은 부품마다 따로 떨어진 조각이라 덩어리가 여럿이고, 부피는 겹친 조각 부피의 합입니다. "뽑은 삼각형"은 만든 그대로의 수입니다.');
lines.push('', failed ? `**문제 ${failed}건**` : '문제 없음');
const text = lines.join('\n');
writeFileSync(join(OUT, 'export-report.md'), text + '\n');
console.log(text);
process.exit(failed ? 1 : 0);
