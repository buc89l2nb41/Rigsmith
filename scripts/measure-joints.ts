// 관절 부피 변화율(LBS·DQS)과 움직임 결정성을 잽니다. 결과는 Markdown 표로 출력합니다.
//  - 메시: 바인드 SDF에서 서피스 네츠, 격자 8mm
//  - 부피 변화율 정의: src/core/skinning.ts jointVolumeChange 주석
//  - 결정성: 같은 시간의 자세를 새 움직임 상태 두 개로 각각 구해 해시를 비교(사슬 물리 포함)
import { createHash } from 'node:crypto';
import os from 'node:os';
import { EXAMPLE_BODIES, EXAMPLE_PLANTS } from '../src/core/examples.ts';
import { DEFAULT_HUMANOID, buildHumanoid, humanoidHeight } from '../src/core/humanoid.ts';
import { extractMesh, meshVolume } from '../src/core/mesh.ts';
import { MotionRig } from '../src/core/motion.ts';
import { prepareParts } from '../src/core/parts.ts';
import { solvePose } from '../src/core/pose.ts';
import { JOINT_TESTS, type JointTest, computeSkinData, measureJoint } from '../src/core/skinning.ts';
import { helperTriples, prepareWeights } from '../src/core/weights.ts';

const CASES = EXAMPLE_BODIES.filter((c) => ['기본', '땅딸막', '길쭉'].includes(c.name));
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

console.log(`# 관절 부피 변화율\n\n- 날짜: ${new Date().toISOString()}\n- 환경: ${os.cpus()[0]?.model.trim()}, Node ${process.version}\n`);
console.log('| 체형 | 보조 본 | 삼각형 | 메시 부피(L) | 메시 시간 | 웨이트 시간 | ' + (Object.keys(JOINT_TESTS) as JointTest[]).map((k) => `${JOINT_TESTS[k].label} ${JOINT_TESTS[k].maxDeg}° LBS / DQS`).join(' | ') + ' |');
console.log('|---|---|---:|---:|---:|---:|' + (Object.keys(JOINT_TESTS) as JointTest[]).map(() => '---:').join('|') + '|');
for (const c of CASES) for (const helpers of [false, true]) {
  const p = { ...DEFAULT_HUMANOID, ...c.params };
  const b = buildHumanoid(p, [], helpers);
  const pps = prepareParts(b.parts);
  const t0 = performance.now();
  const mesh = extractMesh(pps, { cell: 0.008 });
  const t1 = performance.now();
  const sd = computeSkinData(mesh, prepareWeights(pps, b.skeleton.bones.map((x) => x.name), b.skeleton), helperTriples(b.skeleton));
  const t2 = performance.now();
  const cols = (Object.keys(JOINT_TESTS) as JointTest[]).map((k) => {
    const r = measureJoint(mesh, sd, b.skeleton, k);
    return `${pct(r.lbs.ratio)} / ${pct(r.dqs.ratio)}`;
  });
  console.log(`| ${c.name} | ${helpers ? '있음' : '없음'} | ${(mesh.indices.length / 3).toLocaleString()} | ${(meshVolume(mesh.positions, mesh.indices) * 1000).toFixed(1)} | ${((t1 - t0) / 1000).toFixed(1)}s | ${((t2 - t1) / 1000).toFixed(1)}s | ${cols.join(' | ')} |`);
}

// 움직임 결정성
const b = buildHumanoid(DEFAULT_HUMANOID, EXAMPLE_PLANTS);
const hashAt = (mode: 'breathe' | 'walk', t: number) => {
  const rig = new MotionRig(b.skeleton, EXAMPLE_PLANTS);
  const ps = solvePose(b.skeleton, rig.poseAt(t, { mode, armsDown: 1, height: humanoidHeight(DEFAULT_HUMANOID) }), rig.parents);
  const h = createHash('sha256');
  for (const s of ps.skin) h.update(Float64Array.from([...s.q, ...s.t]));
  return h.digest('hex').slice(0, 16);
};
console.log('\n## 움직임 결정성 (심은 본 5사슬 포함, 새 상태 두 개로 같은 시간 자세 비교)\n');
for (const [mode, t] of [['breathe', 1.7], ['walk', 3.3]] as const) {
  const a = hashAt(mode, t);
  const c = hashAt(mode, t);
  console.log(`- ${mode} t=${t}s: ${a} / ${c} → ${a === c ? '같음' : '다름!'}`);
}
