// npm run import-mesh -- <생성.glb> --name <영문이름> [--template legs] [--base 설계.json] [--height 1.75] [--size 0.6] [--facing auto|0|90|180|270] [--cell 0.004] [--close 2] [--keep-fingers] [--out 폴더]
// 이미지 → 3D 생성 모델이 만든 GLB를 Rigsmith 설계로 가져옵니다(scripts/lib/generated-pipeline.ts importGenerated).
//  1. 메시·텍스처 읽기 → 겹친 정점 붙이기 → 텍스처 색을 정점색으로
//  2. 꽉 찬 한 겹으로 다시 뽑기(구멍 닫기, 키를 맞추고 발을 바닥에) → <이름>_source.glb(원본 메시, 고정)
//  3. 틀 뼈대 맞추기(사람형: 손끝 폭·팔 높이, 비사람형: core/fitTemplates.ts) → <이름>.json(style "generated", source = 원본 메시 파일과 해시, base의 심은 사슬 포함)
// 그다음은 다른 설계와 같습니다: npm run design -- check/export <이름>.json
import './lib/node-source.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDesign, parseDesign } from '../src/core/design.ts';
import { withHeight, type HumanoidParams } from '../src/core/humanoid.ts';
import type { TemplateId } from '../src/core/creature.ts';
import type { Facing } from '../src/core/fitTemplates.ts';
import { importGenerated } from './lib/generated-pipeline.ts';

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const input = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const name = opt('name');
if (!input || !name || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) {
  console.error('사용법: npm run import-mesh -- <생성.glb> --name <영문이름> [--template humanoid|legs|radial|spineWave|chain|branch] [--set key=value,…] [--base 설계.json] [--height 1.75] [--size 0.6] [--facing auto|0|90|180|270] [--cell 0.004] [--close 2] [--keep-fingers] [--out 폴더]');
  process.exit(2);
}
let base = opt('base') ? parseDesign(JSON.parse(readFileSync(opt('base')!, 'utf-8'))).design ?? undefined : undefined;
// --set key=value,key=value: 틀 값 몇 개만 바꿔 시작합니다(예: --template chain --set upright=1).
if (opt('set')) {
  base ??= defaultDesign(name, (opt('template') as TemplateId | undefined) ?? 'humanoid');
  for (const kv of opt('set')!.split(',')) { const [k, v] = kv.split('='); base.body[k] = Number(v); }
}
if (base && base.template === 'humanoid' && opt('height')) base.body = withHeight(base.body as unknown as HumanoidParams, Number(opt('height'))) as unknown as typeof base.body;
try {
  const r = importGenerated(new Uint8Array(readFileSync(input)), input, {
    name, base, height: !base && opt('height') ? Number(opt('height')) : undefined, cell: opt('cell') ? Number(opt('cell')) : undefined,
    close: opt('close') !== undefined ? Number(opt('close')) : undefined, foldFingers: !args.includes('--keep-fingers'), outDir: opt('out') ?? join('library', name),
    template: opt('template') as TemplateId | undefined, size: opt('size') ? Number(opt('size')) : undefined,
    facing: opt('facing') === undefined || opt('facing') === 'auto' ? 'auto' : Number(opt('facing')) as Facing,
  });
  console.log([
    `원본: 삼각형 ${r.inTriangles.toLocaleString()} (텍스처 ${r.texture})`,
    `다시 뽑기: ${r.rawTriangles.toLocaleString()} → ${r.stats.triangles.toLocaleString()} 삼각형, 덩어리 ${r.stats.components}, 부피 ${r.stats.volumeL.toFixed(1)}L`,
    r.report ? `뼈대 맞춤: 손끝 반폭 메시 ${(r.report.meshTipX * 100).toFixed(1)} / 대리 몸 ${(r.report.proxyTipX * 100).toFixed(1)}cm, 팔 높이 메시 ${(r.report.meshArmY * 100).toFixed(1)} / 대리 몸 ${(r.report.proxyArmY * 100).toFixed(1)}cm` : `뼈대 맞춤(${r.design.template}): ${r.fitLines.join(' / ')}`,
    `쓴 파일: ${r.sourceFile}, ${r.designFile} (${r.seconds.toFixed(1)}초)`,
  ].join('\n'));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
