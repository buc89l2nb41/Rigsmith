// 검사기: 설계 JSON 하나를 받아 통과·반려와 이유를 돌려줍니다. 에이전트(MCP)와 앱, 명령줄이 같은 함수를 씁니다.
//  - fast: 형식, 틀 규칙(사람형은 표준 본), 뼈 축 끊김, 몸 밖 본, 손가락 분리(사람형), 웨이트(표면 점 2cm) — 수 초
//  - full: fast + 웨이트(표면 점 1cm + 손 격자), GLB 내보내기 검사(덩어리, 메시 손가락 틈, 웨이트 합), 두 번 내보내 해시 비교,
//          관절 부피(참고 값, 통과 기준 없음) — 1분 안팎
import { motionBoneErrors } from '../customMotion.ts';
import { createHashLike } from './hash.ts';
import { type Design, buildFromDesign, colorsOf, designHeight, designInput, loadSource, parseDesign } from '../design.ts';
import { exportCreature } from '../export.ts';
import { checkIntact, templateOf } from '../templates/index.ts';
import { sourceStats, transferWeights } from '../generated.ts';
import type { HumanoidParams } from '../humanoid.ts';
import { readGlb } from '../glb.ts';
import { FINGERS, humanoidHeight, standardBoneNames } from '../humanoid.ts';
import { type Vec3, v3 } from '../math.ts';
import type { Mesh } from '../mesh.ts';
import { prepareParts, sceneDistance } from '../parts.ts';
import { surfacePoints } from '../sample.ts';
import { JOINT_TESTS, type JointTest, measureJoint } from '../skinning.ts';
import { MAX_INFLUENCES, lineageTable, prepareWeights, weightsAt } from '../weights.ts';
import { checkBoneAxes } from './axes.ts';
import { checkFingers, handCellSize } from './fingers.ts';

export type CheckLevel = 'fast' | 'full';
export interface CheckItem { id: string; name: string; ok: boolean; /** 통과 기준이 없는 참고 값 */ info?: boolean; detail: string }
export interface CheckReport {
  ok: boolean;
  level: CheckLevel;
  name: string | null;
  heightCm: number | null;
  items: CheckItem[];
  /** 반려 이유(에이전트가 고칠 수 있는 문장) */
  reasons: string[];
  warnings: string[];
  seconds: number;
  design: Design | null;
  /** 전체 검사에서 내보낸 결과(저장할 때 다시 내보내지 않으려고 둡니다) */
  exported?: ReturnType<typeof exportCreature>;
}

/** opts.repeat: 전체 검사에서 GLB를 두 번 내보내 해시를 비교할지(기본 true). 저장할 때는 끄고 한 번만 내보냅니다. */
export function checkDesign(input: unknown, level: CheckLevel = 'fast', opts: { repeat?: boolean } = {}): CheckReport {
  const t0 = performance.now();
  const items: CheckItem[] = [];
  const add = (id: string, name: string, reasons: string[], detail: string, info = false) => items.push({ id, name, ok: info || reasons.length === 0, info, detail: reasons.length && !info ? reasons.slice(0, 6).join(' ') + (reasons.length > 6 ? ` 외 ${reasons.length - 6}건` : '') : detail });
  const parsed = parseDesign(input);
  add('schema', '설계 형식', parsed.errors, '형식 맞음');
  let exported: ReturnType<typeof exportCreature> | undefined;
  const done = (design: Design | null): CheckReport => {
    const reasons = items.filter((x) => !x.ok).map((x) => `[${x.name}] ${x.detail}`);
    return { ok: reasons.length === 0, level, name: design?.name ?? null, heightCm: design ? Math.round(designHeight(design) * 1000) / 10 : null, items, reasons, warnings: parsed.warnings, seconds: (performance.now() - t0) / 1000, design, exported };
  };
  if (!parsed.design) return done(null);
  const d = parsed.design;
  const humanoid = d.template === 'humanoid';
  const hp = d.body as unknown as HumanoidParams;
  // 반려는 아니지만 알려 줄 것: 사람 범위를 크게 벗어난 키·비율
  if (humanoid) {
    const hgt = humanoidHeight(hp);
    if (hgt < 1.2 || hgt > 2.05) parsed.warnings.push(`키 ${(hgt * 100).toFixed(0)}cm는 어른 사람 범위(대략 145~200cm)를 벗어났습니다. 의도한 것이면 괜찮습니다.`);
    const heads = hgt / hp.headHeight;
    if (heads < 4 || heads > 8.5) parsed.warnings.push(`머리 ${heads.toFixed(1)}개 키입니다(사람은 대략 6~8개, 아이·만화풍은 3~5개).`);
  }
  const b = buildFromDesign(d);
  const pps = prepareParts(b.parts);
  const names = b.skeleton.bones.map((x) => x.name);

  if (humanoid) {
    const missing = standardBoneNames().filter((n) => !names.includes(n));
    add('humanoid', '사람형 규칙', [...missing.map((n) => `표준 본 ${n}이 없습니다.`), ...checkIntact(b, colorsOf(d))], `표준 본 ${standardBoneNames().length}개, 심은 본 ${b.skeleton.bones.length - b.templateBoneCount}개`);
  } else {
    add('template', '틀 규칙', checkIntact(b, colorsOf(d)), `${templateOf(d.template).label} 틀 본 ${b.templateBoneCount}개, 심은 본 ${b.skeleton.bones.length - b.templateBoneCount}개`);
  }
  if (d.motions.length) add('motions', '사용자 움직임', motionBoneErrors(d.motions, names), `${d.motions.map((m) => m.name).join(', ')}`);
  add('axes', '뼈 축 끊김', checkBoneAxes(b.skeleton, pps), '모든 뼈 위가 몸 안');
  const outside = b.skeleton.bones.filter((bn) => !bn.helper && sceneDistance(pps, v3.scale(v3.add(bn.head, bn.tail), 0.5)) >= 0).map((bn) => `${bn.name}의 가운데가 몸 밖에 있습니다.`);
  add('coverage', '몸 밖 본', outside, '모든 본이 몸 안');
  const cell = humanoid ? handCellSize(hp.fingerThickness) : 0.01;
  if (humanoid) {
    const fr = checkFingers(b.skeleton, pps, cell);
    add('fingers', '손가락 분리', fr.reasons, `최소 틈 ${(fr.minGap * 1000).toFixed(1)}mm (필요 ${(fr.requiredGap * 1000).toFixed(1)}mm)`);
  }

  // 웨이트: 표면 점에서 합, 빈 웨이트, 본 수, 새기
  const lo: Vec3 = [1e9, 1e9, 1e9];
  const hi: Vec3 = [-1e9, -1e9, -1e9];
  for (const pp of pps) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], pp.bound.center[a] - pp.bound.radius);
    hi[a] = Math.max(hi[a], pp.bound.center[a] + pp.bound.radius);
  }
  const pts = surfacePoints(pps, lo, hi, level === 'full' ? 0.01 : 0.02);
  if (level === 'full' && humanoid) {
    for (const side of ['Left', 'Right']) {
      const hb = b.skeleton.bones.filter((x) => x.name.startsWith(side) && (x.name.endsWith('Hand') || /Proximal|Intermediate|Distal/.test(x.name)));
      const hlo: Vec3 = [1e9, 1e9, 1e9];
      const hhi: Vec3 = [-1e9, -1e9, -1e9];
      for (const x of hb) for (const q of [x.head, x.tail]) for (let a = 0; a < 3; a++) { hlo[a] = Math.min(hlo[a], q[a] - 0.05); hhi[a] = Math.max(hhi[a], q[a] + 0.05); }
      surfacePoints(pps, hlo, hhi, cell, pts);
    }
  }
  const w = prepareWeights(pps, names, b.skeleton);
  const sameLine = lineageTable(b.skeleton);
  const scratch = new Float64Array(pps.length);
  let bad = 0, empty = 0, over = 0, leak = 0;
  const leakPairs = new Map<string, number>();
  for (const p of pts) {
    const vw = weightsAt(w, p, scratch);
    if (!vw.bones.length) { empty++; continue; }
    if (vw.bones.length > MAX_INFLUENCES) over++;
    if (Math.abs(vw.weights.reduce((a, c) => a + c, 0) - 1) > 1e-9) bad++;
    const leaked = vw.bones.filter((bn, i) => vw.weights[i] > 0.01 && !sameLine(bn, vw.ownerBone));
    if (leaked.length) { leak++; for (const bn of leaked) { const k = `${names[vw.ownerBone]} 자리에 ${names[bn]} 웨이트`; leakPairs.set(k, (leakPairs.get(k) ?? 0) + 1); } }
  }
  const wr: string[] = [];
  if (bad) wr.push(`웨이트 합이 1이 아닌 점 ${bad}개`);
  if (empty) wr.push(`웨이트가 없는 점 ${empty}개`);
  if (over) wr.push(`본 5개 이상에 걸린 점 ${over}개`);
  if (leak) wr.push(`웨이트가 관계없는 부위로 새는 점 ${leak}개: ${[...leakPairs.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}(${v})`).join(', ')}. 두 부위가 너무 가깝습니다(굵기·폭·길이를 조정하세요).`);
  add('weights', '웨이트', wr, `표면 점 ${pts.length.toLocaleString()}개에서 합 1, 새기 0`);

  // 생성 메시: 원본 파일·해시·한 덩어리
  const generated = d.style === 'generated';
  let src: ReturnType<typeof loadSource> | null = null;
  if (generated) {
    try {
      src = loadSource(d);
      const st = sourceStats(src.mesh);
      add('source', '원본 메시', st.components === 1 ? [] : [`원본 메시가 ${st.components}덩어리입니다. 다시 뽑기(import-mesh)를 다시 하세요.`], `${d.source!.file} · 삼각형 ${st.triangles.toLocaleString()} · 한 덩어리 · 해시 맞음`);
    } catch (e) {
      add('source', '원본 메시', [e instanceof Error ? e.message : String(e)], '');
      return done(d);
    }
  }

  if (level === 'full') {
    const input = designInput(d);
    const r1 = exportCreature(input, d.name);
    exported = r1;
    const r2 = opts.repeat === false ? null : exportCreature(input, d.name);
    const tris = (r1.mesh.indices.length / 3).toLocaleString();
    // 부품별 방식은 부품마다 따로 떨어진 조각이 정상입니다.
    if (d.style === 'lowpolyPieces') add('mesh', '조각', [], `조각 메시 ${r1.components}덩어리, 삼각형 ${tris}개(정점 ${(r1.mesh.positions.length / 3).toLocaleString()}개)`, true);
    else add('mesh', '한 덩어리', r1.components === 1 ? [] : [`내보낸 메시가 ${r1.components}덩어리입니다.`], `덩어리 1, 삼각형 ${tris}개, 부피 ${(r1.volumeM3 * 1000).toFixed(1)}L`);
    if (humanoid && !generated) {
      const mf = meshFingerGaps(r1.mesh, b.skeleton);
      add('meshFingers', '메시 손가락 틈', mf.fused.map((x) => `내보낸 메시에서 ${x}가 붙었습니다.`), `${mf.total - mf.fused.length}/${mf.total} 틈 있음`);
    }
    const glbR: string[] = [];
    for (const v of r1.variants) {
      const g = glbWeightCheck(v.glb);
      if (g) glbR.push(`${v.fileName}: ${g}`);
    }
    add('glb', 'GLB 웨이트', glbR, humanoid ? '두 판(보조 본 있음·없음) 모두 웨이트 합 1, 본 번호 정상' : '웨이트 합 1, 본 번호 정상');
    if (r2) {
      const same = r1.variants.every((v, i) => createHashLike(v.glb) === createHashLike(r2.variants[i].glb));
      add('determinism', '결정성', same ? [] : ['같은 설계로 두 번 내보낸 GLB가 다릅니다.'], '두 번 내보낸 GLB 해시가 같음');
    }
    if (generated && src) {
      const tr = transferWeights(src.mesh, buildFromDesign(d, true), src.foldFingers);
      add('genWeights', '생성 메시 웨이트(참고)', [], `새는 정점 ${tr.leaks.toLocaleString()}개${tr.leakPairs.length ? ` (${tr.leakPairs.slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}. 생성 메시에서 붙어 나온 부위(허벅지 안쪽, 팔 뿌리 사이 등)에서 생깁니다${src.foldFingers ? '. 네 손가락은 손으로 모음' : ''}.`, true);
    }
    if (humanoid && !generated) {
      const v0 = r1.variants.find((v) => v.helpers)!;
      const sk = buildFromDesign(d, true).skeleton;
      const jv = (Object.keys(JOINT_TESTS) as JointTest[]).map((k) => `${JOINT_TESTS[k].label} ${JOINT_TESTS[k].maxDeg}° LBS ${(measureJoint(r1.mesh, v0.skin, sk, k).lbs.ratio * 100).toFixed(1)}%`);
      add('joints', '관절 부피(참고)', [], d.style === 'lowpolyPieces' ? '부품별 방식은 본에 100% 붙어 관절이 찌그러지지 않습니다(조각끼리 겹쳐 틈을 가림).' : jv.join(', '), true);
    }
    add('mass', '질량·크기(참고)', [], `${r1.massKg.toFixed(2)}kg(물 밀도 가정), 크기 ${r1.sizeM.map((x) => (x * 100).toFixed(0)).join('×')}cm, 질량 중심 높이 ${(r1.centerOfMass[1] * 100).toFixed(1)}cm`, true);
  }
  return done(d);
}

function meshFingerGaps(mesh: Mesh, sk: ReturnType<typeof buildFromDesign>['skeleton']) {
  const byName = new Map(sk.bones.map((x) => [x.name, x]));
  const mid = (n: string): Vec3 => v3.scale(v3.add(byName.get(n)!.head, byName.get(n)!.tail), 0.5);
  const fused: string[] = [];
  let total = 0;
  for (const side of ['Left', 'Right']) for (let i = 1; i < FINGERS.length - 1; i++) for (const ph of ['Proximal', 'Intermediate', 'Distal']) {
    total++;
    if (segmentCrossings(mesh, mid(`${side}${FINGERS[i]}${ph}`), mid(`${side}${FINGERS[i + 1]}${ph}`)) < 2) fused.push(`${side}${FINGERS[i]}${ph}와 ${side}${FINGERS[i + 1]}${ph}`);
  }
  return { fused, total };
}

/** 선분이 메시 삼각형을 몇 번 지나는지 */
export function segmentCrossings(mesh: Mesh, a: Vec3, b: Vec3): number {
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

/** GLB를 다시 읽어 웨이트 합과 본 번호를 봅니다. 문제가 없으면 빈 문자열 */
function glbWeightCheck(bytes: Uint8Array): string {
  const { json, bin } = readGlb(bytes);
  const prim = json.meshes[0].primitives[0];
  const acc = (i: number) => json.accessors[i];
  const view = (i: number) => json.bufferViews[acc(i).bufferView];
  const nV = acc(prim.attributes.POSITION).count;
  const jv = view(prim.attributes.JOINTS_0), wv = view(prim.attributes.WEIGHTS_0);
  const joints = new Uint16Array(bin.buffer.slice(bin.byteOffset + jv.byteOffset, bin.byteOffset + jv.byteOffset + jv.byteLength));
  const weights = new Float32Array(bin.buffer.slice(bin.byteOffset + wv.byteOffset, bin.byteOffset + wv.byteOffset + wv.byteLength));
  const nJ = json.skins[0].joints.length;
  let bad = 0, badJ = 0;
  for (let i = 0; i < nV; i++) {
    let s = 0;
    for (let k = 0; k < 4; k++) { s += weights[i * 4 + k]; if (weights[i * 4 + k] > 0 && joints[i * 4 + k] >= nJ) badJ++; }
    if (Math.abs(s - 1) > 1e-5) bad++;
  }
  return [bad ? `웨이트 합이 1이 아닌 정점 ${bad}개` : '', badJ ? `잘못된 본 번호 ${badJ}개` : ''].filter(Boolean).join(', ');
}

/** 사람이 읽는 보고서(Markdown) */
export function formatReport(r: CheckReport): string {
  const lines = [
    `## ${r.ok ? '통과' : '반려'}: ${r.name ?? '(이름 없음)'}${r.heightCm ? ` · ${r.design && r.design.template !== 'humanoid' ? '높이' : '키'} ${r.heightCm}cm` : ''} · ${r.level === 'full' ? '전체' : '빠른'} 검사 ${r.seconds.toFixed(1)}초`,
    '',
    '| 검사 | 결과 | 내용 |',
    '|---|---|---|',
    ...r.items.map((x) => `| ${x.name} | ${x.info ? '참고' : x.ok ? '통과' : '**반려**'} | ${x.detail.replace(/\|/g, '/')} |`),
  ];
  if (r.warnings.length) lines.push('', '알림: ' + r.warnings.join(' '));
  return lines.join('\n');
}
