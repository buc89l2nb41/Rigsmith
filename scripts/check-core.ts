// 코어 검사(1단계 3~7일차 범위): 웨이트 합, 웨이트 새기, 본 덮기, 표준 본, 손가락 분리, 결정성.
// 메시를 아직 뽑지 않으므로 표면 점을 정점 대신 씁니다.
//  - 몸 전체: 1cm 격자 점을 표면 위로 옮긴 점
//  - 손: 손 부분 메시 격자(키 × 0.0012) 간격으로 같은 방법
import { createHash } from 'node:crypto';
import { checkBoneAxes } from '../src/core/checks/axes.ts';
import { checkFingers, handCellSize } from '../src/core/checks/fingers.ts';
import { EXAMPLE_BODIES, EXAMPLE_PLANTS } from '../src/core/examples.ts';
import { DEFAULT_HUMANOID, HUMANOID_PARAM_RANGES, type HumanoidParams, buildHumanoid, checkTemplateIntact, humanoidHeight, standardBoneNames, withHeight } from '../src/core/humanoid.ts';
import type { PlantSpec } from '../src/core/planted.ts';
import { type Vec3, v3 } from '../src/core/math.ts';
import { prepareParts, sceneDistance } from '../src/core/parts.ts';
import { surfacePoints } from '../src/core/sample.ts';
import { MAX_INFLUENCES, lineageTable, prepareWeights, weightsAt } from '../src/core/weights.ts';

const CASES: { name: string; params: Partial<HumanoidParams>; planted?: PlantSpec[] }[] = [
  ...EXAMPLE_BODIES,
  { name: '심은 본(머리끈·꼬리·귀·더듬이)', params: {}, planted: EXAMPLE_PLANTS },
  { name: '심은 본 + 땅딸막', params: EXAMPLE_BODIES[1].params, planted: EXAMPLE_PLANTS },
  { name: '심은 본 + 머리 큼', params: { headHeight: 0.4 }, planted: EXAMPLE_PLANTS },
  { name: '잘못 심음(반려되어야 함)', params: {}, planted: [EXAMPLE_PLANTS[0], { ...EXAMPLE_PLANTS[0] }, { ...EXAMPLE_PLANTS[1], parent: 'Nope' }, { ...EXAMPLE_PLANTS[2], segments: 40 }, { ...EXAMPLE_PLANTS[3], name: '귀' }] },
]

interface Report {
  name: string; samples: number; handSamples: number; ms: number;
  badSum: number; empty: number; overMax: number; multi: number; leak: number; leakPairs: string;
  uncoveredBones: string[]; missingStandard: string[]; templateReasons: string[]; bones: number; fingerOk: boolean; fingerReasons: string[]; minGap: number; requiredGap: number; hash: string;
}

function run(name: string, p: HumanoidParams, planted: PlantSpec[] = []): Report {
  const t0 = performance.now();
  const b = buildHumanoid(p, planted);
  const names = b.skeleton.bones.map((x) => x.name);
  const pps = prepareParts(b.parts);
  const w = prepareWeights(pps, names, b.skeleton);
  const sameLine = lineageTable(b.skeleton);

  const lo: Vec3 = [1e9, 1e9, 1e9];
  const hi: Vec3 = [-1e9, -1e9, -1e9];
  for (const pp of pps) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a], pp.bound.center[a] - pp.bound.radius);
    hi[a] = Math.max(hi[a], pp.bound.center[a] + pp.bound.radius);
  }
  const pts = surfacePoints(pps, lo, hi, 0.01);
  const bodyCount = pts.length;
  // 손 부분: 손·손가락 본을 감싸는 상자
  const cell = handCellSize(p.fingerThickness);
  for (const side of ['Left', 'Right']) {
    const hb = b.skeleton.bones.filter((x) => x.name.startsWith(side) && (x.name.endsWith('Hand') || /Proximal|Intermediate|Distal/.test(x.name)));
    const hlo: Vec3 = [1e9, 1e9, 1e9];
    const hhi: Vec3 = [-1e9, -1e9, -1e9];
    for (const x of hb) for (const q of [x.head, x.tail]) for (let a = 0; a < 3; a++) {
      hlo[a] = Math.min(hlo[a], q[a] - 0.05);
      hhi[a] = Math.max(hhi[a], q[a] + 0.05);
    }
    surfacePoints(pps, hlo, hhi, cell, pts);
  }

  const hash = createHash('sha256');
  const scratch = new Float64Array(pps.length);
  const leakPairs = new Map<string, number>();
  let badSum = 0, empty = 0, overMax = 0, multi = 0, leak = 0;
  for (const pt of pts) {
    const vw = weightsAt(w, pt, scratch);
    if (vw.bones.length === 0) { empty++; continue; }
    if (vw.bones.length > MAX_INFLUENCES) overMax++;
    if (vw.weights[1] > 0.01) multi++;
    const s = vw.weights.reduce((a, c) => a + c, 0);
    if (Math.abs(s - 1) > 1e-9) badSum++;
    // 웨이트 새기: 가장 가까운 부품의 본과 같은 줄기가 아닌 본이 1% 넘게 끼어든 점
    const leaked = vw.bones.filter((bn, i) => vw.weights[i] > 0.01 && !sameLine(bn, vw.ownerBone));
    if (leaked.length) {
      leak++;
      for (const bn of leaked) { const key = `${names[vw.ownerBone]}←${names[bn]}`; leakPairs.set(key, (leakPairs.get(key) ?? 0) + 1); }
    }
    hash.update(Float64Array.from([...pt, ...vw.bones, ...vw.weights]));
  }
  const uncoveredBones = b.skeleton.bones
    .filter((bn) => !bn.helper)
    .filter((bn) => sceneDistance(pps, v3.scale(v3.add(bn.head, bn.tail), 0.5)) >= 0)
    .map((bn) => bn.name);
  const missingStandard = standardBoneNames().filter((n) => !names.includes(n));
  const fr = checkFingers(b.skeleton, pps, cell);
  const templateReasons = [...checkTemplateIntact(b, p), ...checkBoneAxes(b.skeleton, pps)];
  return {
    name, samples: bodyCount, handSamples: pts.length - bodyCount, ms: performance.now() - t0,
    badSum, empty, overMax, multi, leak,
    leakPairs: [...leakPairs.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', '),
    uncoveredBones, missingStandard, templateReasons, bones: names.length, fingerOk: fr.ok, fingerReasons: fr.reasons, minGap: fr.minGap, requiredGap: fr.requiredGap,
    hash: hash.digest('hex').slice(0, 16),
  };
}

let fail = 0;
const details: string[] = [];
console.log('| 경우 | 키 | 본 | 표면 점(몸+손) | 합≠1 | 웨이트 없음 | 본 5개 이상 | 이음매 점 | 새는 점 | 몸 밖 본 | 빠진 표준 본 | 손가락 분리 (최소 틈 / 필요) | 결정성 | 시간 |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---|---|---|---|---|---:|');
for (const c of CASES) {
  const p = { ...DEFAULT_HUMANOID, ...c.params };
  const r = run(c.name, p, c.planted);
  const again = run(c.name, p, c.planted);
  const deterministic = again.hash === r.hash;
  const ok = r.badSum === 0 && r.empty === 0 && r.overMax === 0 && r.leak === 0 && r.uncoveredBones.length === 0 && r.missingStandard.length === 0 && r.templateReasons.length === 0 && r.fingerOk && deterministic;
  const expectReject = c.name.includes('반려되어야');
  if (expectReject) { if (r.templateReasons.length === 0) fail++; } else if (!ok) fail++;
  if (r.templateReasons.length) details.push(`- ${r.name} 사람형 규칙: ${r.templateReasons.join(' ')}`);
  if (r.fingerReasons.length) details.push(`- ${r.name}: ${r.fingerReasons.slice(0, 4).join(' ')}${r.fingerReasons.length > 4 ? ` 외 ${r.fingerReasons.length - 4}건` : ''}`);
  console.log(`| ${r.name} | ${(humanoidHeight(p) * 100).toFixed(0)}cm | ${r.bones} | ${r.samples}+${r.handSamples} | ${r.badSum} | ${r.empty} | ${r.overMax} | ${((100 * r.multi) / (r.samples + r.handSamples)).toFixed(1)}% | ${r.leak}${r.leak ? ` (${r.leakPairs})` : ''} | ${r.uncoveredBones.join(', ') || '없음'} | ${r.missingStandard.join(', ') || '없음'}${r.templateReasons.length ? ` / 규칙 위반 ${r.templateReasons.length}건` : ''} | ${r.fingerOk ? '통과' : '실패'} (${(r.minGap * 1000).toFixed(1)} / ${(r.requiredGap * 1000).toFixed(1)}mm) | ${deterministic ? '2회 같음' : '2회 다름!'} | ${(r.ms / 1000).toFixed(1)}s |`);
}
// 슬라이더 끝값 훑기: 매개변수 하나씩 최소·최대(나머지는 기본), 키 최소·최대. 빠른 검사(뼈 축 끊김, 손가락 분리, 틀 규칙)만 합니다.
const sweep: string[] = [];
const sweepCases: [string, HumanoidParams][] = [];
for (const key of Object.keys(HUMANOID_PARAM_RANGES) as (keyof HumanoidParams)[]) {
  const [lo, hi] = HUMANOID_PARAM_RANGES[key];
  sweepCases.push([`${key}=${lo}`, { ...DEFAULT_HUMANOID, [key]: lo }], [`${key}=${hi}`, { ...DEFAULT_HUMANOID, [key]: hi }]);
}
sweepCases.push(['키 0.8m', withHeight(DEFAULT_HUMANOID, 0.8)], ['키 2.6m', withHeight(DEFAULT_HUMANOID, 2.6)]);
for (const [label, p] of sweepCases) {
  const b = buildHumanoid(p);
  const pps = prepareParts(b.parts);
  const reasons = [...checkBoneAxes(b.skeleton, pps), ...checkTemplateIntact(b, p), ...checkFingers(b.skeleton, pps, handCellSize(p.fingerThickness)).reasons];
  if (reasons.length) { fail++; sweep.push(`- ${label}: ${reasons.slice(0, 3).join(' ')}${reasons.length > 3 ? ` 외 ${reasons.length - 3}건` : ''}`); }
}
console.log(`\n슬라이더 끝값 ${sweepCases.length}경우: ${sweep.length ? `실패 ${sweep.length}` : '모두 통과'}`);
if (sweep.length) console.log(sweep.join('\n'));
if (details.length) console.log('\n실패·반려 이유\n' + details.join('\n'));
console.log(fail ? `\n실패 ${fail}건` : '\n모두 통과');
process.exit(fail ? 1 : 0);
