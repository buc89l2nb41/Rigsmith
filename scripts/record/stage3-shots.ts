// 3단계 README 그림: 비사람형 틀 5가지 + 불가사리를 클레이 화면에서 움직이는 중에 찍어 한 장(3×2)으로 붙입니다.
// 실제 화면(자동 입력)이고 꾸민 장면은 없습니다. 결과: docs/images/07-templates.png
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { type Design, designFraming, parseDesign } from '../../src/core/design.ts';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const load = (f: string) => parseDesign(JSON.parse(readFileSync(`designs/${f}.json`, 'utf-8'))).design!;
const starfish = parseDesign({ name: 'Starfish', template: 'radial', body: { arms: 5, mantleHeight: 0, armLength: 0.25, armRadius: 0.035, bodyRadius: 0.09, droop: 0, armSegments: 4 }, palette: { body: '#d9893f', accent: '#f2d08a' } }).design!;
const CASES: [Design, string, number, number][] = [
  [load('Octopus'), 'crawl', 0.6, 0.45],
  [load('Spider'), 'walk', 0.7, 0.4],
  [load('Snake'), 'slither', 0.9, 0.55],
  [load('Fish'), 'swim', 1.1, 0.3],
  [load('Antler'), 'sway', 0.5, 0.15],
  [starfish, 'idle', 0.4, 0.7],
];

const server = await createServer({ server: { port: 5193, strictPort: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 500, height: 400 }, deviceScaleFactor: 1 });
await page.goto((server.resolvedUrls?.local[0] ?? 'http://localhost:5193/') + '?render');
await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 60000 });
const shots: string[] = [];
for (const [d, motion, yaw, pitch] of CASES) {
  const f = designFraming(d);
  await page.evaluate((s) => (window as any).rigsmithBench.shot(s), { design: d, motion, time: 5.3, skeleton: false, yaw, pitch, distance: f.distance * 0.9, target: f.target });
  shots.push((await page.locator('#view').screenshot()).toString('base64'));
}
// tsx가 함수에 넣는 도우미(__name)가 브라우저에 없어서, 브라우저 쪽 코드는 문자열로 넘깁니다.
const COMPOSE = `async (shots) => {
  const ims = await Promise.all(shots.map((b64) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = 'data:image/png;base64,' + b64; })));
  const c = document.createElement('canvas');
  c.width = ims[0].width * 3;
  c.height = ims[0].height * 2;
  const g = c.getContext('2d');
  ims.forEach((im, i) => g.drawImage(im, (i % 3) * im.width, Math.floor(i / 3) * im.height));
  return c.toDataURL('image/png').split(',')[1];
}`;
const png = await page.evaluate(([code, arg]) => (0, eval)(code)(arg), [COMPOSE, shots] as const) as string;
writeFileSync(join(process.cwd(), 'docs', 'images', '07-templates.png'), Buffer.from(png, 'base64'));
await browser.close();
await server.close();
console.log('docs/images/07-templates.png');
