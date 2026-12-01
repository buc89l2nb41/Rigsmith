// 설계 JSON 명령줄 도구
import './lib/node-source.ts';
//   npx tsx scripts/design.ts check <파일> [--full]   검사(빠른/전체)
//   npx tsx scripts/design.ts export <파일> [폴더]    GLB 내보내기(사람형은 두 판, 기본 out/)
//   npx tsx scripts/design.ts examples                designs/에 예시 설계 쓰기
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkDesign, formatReport } from '../src/core/checks/index.ts';
import { defaultDesign, designInput, parseDesign, serializeDesign } from '../src/core/design.ts';
import { EXAMPLE_BODIES, EXAMPLE_PLANTS } from '../src/core/examples.ts';
import { exportCreature } from '../src/core/export.ts';
import { DEFAULT_HUMANOID } from '../src/core/humanoid.ts';

const [cmd, file, extra] = process.argv.slice(2);
if (cmd === 'check') {
  const r = checkDesign(readFileSync(file, 'utf-8'), extra === '--full' ? 'full' : 'fast');
  console.log(formatReport(r));
  process.exit(r.ok ? 0 : 1);
} else if (cmd === 'export') {
  const p = parseDesign(readFileSync(file, 'utf-8'));
  if (!p.design) { console.error(p.errors.join('\n')); process.exit(1); }
  const d = p.design;
  const out = extra ?? 'out';
  mkdirSync(out, { recursive: true });
  const r = exportCreature(designInput(d), d.name);
  for (const v of r.variants) { writeFileSync(join(out, v.fileName), v.glb); console.log(join(out, v.fileName), `${(v.glb.length / 1024).toFixed(0)}KB`); }
} else if (cmd === 'examples') {
  const mk = (name: string, f: (d: ReturnType<typeof defaultDesign>) => void) => { const d = defaultDesign(name); f(d); writeFileSync(join('designs', `${name}.json`), serializeDesign(d)); console.log(`designs/${name}.json`); };
  mk('Basic', () => {});
  mk('Planted', (d) => { d.plants = EXAMPLE_PLANTS.map((p) => ({ ...p })); });
  mk('Stocky', (d) => { d.body = { ...DEFAULT_HUMANOID, ...EXAMPLE_BODIES[1].params }; d.palette.shirt = '#d9805a'; });
  mk('TallThin', (d) => { d.body = { ...DEFAULT_HUMANOID, ...EXAMPLE_BODIES[2].params }; d.palette.shirt = '#7fb38a'; });
  // 비사람형 틀 예시(기본값)
  for (const [name, t] of [['Snake', 'chain'], ['Octopus', 'radial'], ['Spider', 'legs'], ['Fish', 'spineWave'], ['Antler', 'branch']] as const) mk(name, (d) => { Object.assign(d, defaultDesign(name, t)); });
} else {
  console.log('사용법: check <파일> [--full] | export <파일> [폴더] | examples');
}
