// npm run gen-guide -- <설계.json> [--out 폴더]
// 설계 JSON → 생성 가이드: 이미지 요청 문장(영어)·피할 것·주의사항·3D 생성 설정(<이름>_guide.md, <이름>_prompt.json)
// + 기준 그림(<이름>_ref_<보기>.png): 지금 설계를 클레이로 그린 그림. 이미지 생성기에 "이 자세·비율로"라는 참고 그림으로 함께 넣습니다.
import './lib/node-source.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { designFraming, parseDesign } from '../src/core/design.ts';
import { generationGuide } from '../src/core/genPrompt.ts';

const args = process.argv.slice(2);
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!file) { console.error('사용법: npm run gen-guide -- <설계.json> [--out 폴더]'); process.exit(2); }
const p = parseDesign(JSON.parse(readFileSync(file, 'utf-8')));
if (!p.design) { console.error(p.errors.join('\n')); process.exit(1); }
const d = { ...p.design, style: 'clay' as const };
const i = args.indexOf('--out');
const out = i >= 0 ? args[i + 1] : join('out', 'guides', d.name);
mkdirSync(out, { recursive: true });
const g = generationGuide(d);

// 기준 그림: 정면·옆면(·뒤쪽 3/4). 클레이 화면, 정지 자세(사람형은 T포즈)
const VIEW_YAW: Record<string, number> = { front: 0, side: -Math.PI / 2, 'three-quarter back': Math.PI * 0.8, 'three-quarter view from slightly above': 0.6, 'side view': -Math.PI / 2, 'view from above at about 45 degrees': 0.5 };
const server = await createServer({ server: { port: 5195, strictPort: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const refs: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 768, height: 768 } });
  await page.goto((server.resolvedUrls?.local[0] ?? 'http://localhost:5195/') + '?render');
  await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 60000 });
  const f = designFraming(d);
  for (const v of g.imagePrompts) {
    const pitch = /above/.test(v.view) ? (v.view.includes('45') ? 0.75 : 0.45) : 0.03;
    await page.evaluate((s) => (window as any).rigsmithBench.shot(s), { design: d, skeleton: false, motion: 'still', yaw: VIEW_YAW[v.view] ?? 0, pitch, distance: f.distance, target: f.target });
    const name = `${d.name}_ref_${v.view.replace(/[^a-z]+/g, '-')}.png`;
    writeFileSync(join(out, name), await page.locator('#view').screenshot());
    refs.push(name);
  }
} finally { await browser.close(); await server.close(); }

writeFileSync(join(out, `${d.name}_guide.md`), g.markdown + `\n## 기준 그림\n\n${refs.map((r) => `- ${r}`).join('\n')}\n`);
writeFileSync(join(out, `${d.name}_prompt.json`), JSON.stringify({ name: g.name, template: g.template, imagePrompts: g.imagePrompts, negative: g.negative, meshSettings: g.meshSettings, notes: g.notes, references: refs }, null, 2) + '\n');
console.log(`${join(out, d.name + '_guide.md')}\n${join(out, d.name + '_prompt.json')}\n${refs.map((r) => join(out, r)).join('\n')}`);
