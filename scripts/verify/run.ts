// npm run verify: 흩어진 검사·측정을 차례로 돌리고 결과를 docs/verify/에 Markdown·JSON으로 남깁니다.
//  1. 코어 검사(예시 체형 12 + 슬라이더 끝값 24)      scripts/check-core.ts
//  2. 관절 부피(LBS·DQS, 보조 본 있음·없음)            scripts/measure-joints.ts
//  3. 화면 fps(Chrome, GPU)                              scripts/bench/fps.ts
//  4. GLB 내보내기 + 다시 읽기 + 결정성                  scripts/export.ts
//  5. 예시 설계 JSON 빠른 검사                          scripts/design.ts check designs/*.json
//  6. 스프라이트 시트(로우폴리 부품별·한 덩어리, headless Chrome)  scripts/sprites.ts
//  7. (Blender가 있으면) GLB 불러오기·IK 타깃 확인       scripts/blender/*.py
// 각 단계의 종료 코드로 통과·실패를 정합니다. 숫자는 각 보고서에 있고, 여기서는 묶기만 합니다.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'docs', 'verify');
mkdirSync(OUT, { recursive: true });
const BLENDER = process.env.BLENDER_PATH ?? 'D:/Program Files/Blender Foundation/Blender 5.1/blender.exe';
const only = process.argv.slice(2);

interface Step { id: string; name: string; cmd: string; args: string[]; out: string; optional?: boolean; after?: () => void }
const tsx = (script: string, ...a: string[]): [string, string[]] => [process.execPath, ['--import', 'tsx', script, ...a]];
const steps: Step[] = [
  { id: 'core', name: '코어 검사', ...pair(tsx('scripts/check-core.ts')), out: 'core.md' },
  { id: 'joints', name: '관절 부피', ...pair(tsx('scripts/measure-joints.ts')), out: 'joints.md' },
  { id: 'fps', name: '화면 fps', ...pair(tsx('scripts/bench/fps.ts')), out: 'fps-log.txt', after: () => copyIf('bench-out/fps.md', 'fps.md') },
  { id: 'export', name: 'GLB 내보내기', ...pair(tsx('scripts/export.ts')), out: 'export.md' },
  ...readdirSync('designs').filter((f) => f.endsWith('.json')).map((f) => ({ id: `design-${f}`, name: `설계 ${f}`, ...pair(tsx('scripts/design.ts', 'check', `designs/${f}`)), out: `design-${f.replace('.json', '')}.md` })),
  ...(['lowpolyPieces', 'lowpolyJoined'] as const).map((st) => ({ id: `sprites-${st}`, name: `스프라이트 ${st}`, ...pair(tsx('scripts/sprites.ts', 'designs/Planted.json', '--style', st, '--out', `out/sprites-${st}`)), out: `sprites-${st}.txt` })),
  { id: 'sprites-creatures', name: '스프라이트 비사람형(거미·문어)', ...pair(tsx('scripts/sprites.ts', 'designs/Spider.json', '--style', 'lowpolyPieces', '--out', 'out/sprites-creatures')), out: 'sprites-creatures.txt', after: () => { spawnSync(process.execPath, ['--import', 'tsx', 'scripts/sprites.ts', 'designs/Octopus.json', '--out', 'out/sprites-creatures'], { stdio: 'ignore' }); } },
];
if (existsSync(BLENDER)) {
  steps.push(
    { id: 'blender-glb', name: 'Blender 불러오기', cmd: BLENDER, args: ['--background', '--factory-startup', '--python', 'scripts/blender/verify_glb.py', '--', 'out/Humanoid.glb', 'out/Humanoid_noHelpers.glb', 'out/HumanoidPlanted.glb', 'out/PiecesPlanted.glb', 'out/PiecesPlanted_noHelpers.glb', 'out/JoinedPlanted.glb', 'out/JoinedPlanted_noHelpers.glb', 'out/Snake.glb', 'out/Tentacle.glb', 'out/Octopus.glb', 'out/OctopusPieces.glb', 'out/Starfish.glb', 'out/Spider.glb', 'out/Dog.glb', 'out/Fish.glb', 'out/Antler.glb'], out: 'blender-glb.txt', optional: true },
    { id: 'blender-ik', name: 'Blender IK 타깃', cmd: BLENDER, args: ['--background', '--factory-startup', '--python', 'scripts/blender/check_ik.py', '--', 'out/Humanoid.glb'], out: 'blender-ik.txt', optional: true },
  );
}
function pair([cmd, args]: [string, string[]]) { return { cmd, args }; }
function copyIf(from: string, to: string) { if (existsSync(from)) copyFileSync(from, join(OUT, to)); }

const results: { id: string; name: string; ok: boolean; seconds: number; file: string; skipped?: boolean }[] = [];
for (const s of steps) {
  if (only.length && !only.some((o) => s.id.startsWith(o))) continue;
  process.stderr.write(`▶ ${s.name} … `);
  const t0 = performance.now();
  const r = spawnSync(s.cmd, s.args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const seconds = (performance.now() - t0) / 1000;
  let text = (r.stdout ?? '') + (r.stderr ? `\n<!-- stderr -->\n${r.stderr}` : '');
  // Blender 출력은 검증 줄만 남깁니다.
  if (s.cmd === BLENDER) text = text.split('\n').filter((l) => /RIGSMITH_VERIFY|IKCHECK|Error|Traceback/.test(l)).join('\n');
  writeFileSync(join(OUT, s.out), text);
  s.after?.();
  const ok = r.status === 0 && !(s.cmd === BLENDER && /Traceback/.test(text));
  results.push({ id: s.id, name: s.name, ok, seconds, file: s.out });
  process.stderr.write(`${ok ? '통과' : '실패'} (${seconds.toFixed(0)}s)\n`);
}

const env = {
  date: new Date().toISOString(),
  cpu: os.cpus()[0]?.model.trim(),
  ramGB: Math.round(os.totalmem() / 2 ** 30),
  os: `${os.type()} ${os.release()}`,
  node: process.version,
  blender: existsSync(BLENDER) ? BLENDER : null,
};
const allOk = results.every((r) => r.ok);
writeFileSync(join(OUT, 'verify.json'), JSON.stringify({ env, ok: allOk, results }, null, 2) + '\n');
const md = [
  `# 검증 결과 (${allOk ? '모두 통과' : '실패 있음'})`,
  '',
  `- 날짜: ${env.date}`,
  `- 환경: ${env.cpu}, RAM ${env.ramGB}GB, ${env.os}, Node ${env.node}${env.blender ? ', Blender 5.1' : ''}`,
  '',
  '| 단계 | 결과 | 시간 | 보고서 |',
  '|---|---|---:|---|',
  ...results.map((r) => `| ${r.name} | ${r.ok ? '통과' : '**실패**'} | ${r.seconds.toFixed(0)}s | [${r.file}](${r.file}) |`),
  '',
].join('\n');
writeFileSync(join(OUT, 'verify.md'), md);
console.log(md);
process.exit(allOk ? 0 : 1);
