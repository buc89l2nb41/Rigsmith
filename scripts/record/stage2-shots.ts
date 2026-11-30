// 2단계 README 그림 2장을 실제 화면에서 찍습니다(자동 입력, 꾸민 장면 없음).
//  - docs/images/05-styles.png: 같은 설계(Planted)를 클레이 · 도형풍 조각 · 도형풍 이은으로 나란히
//  - docs/images/06-sprites.png: 도형풍 조각 스프라이트 시트의 걷기 4방향(S, W, N, E) 줄
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { parseDesign } from '../../src/core/design.ts';
import { humanoidHeight } from '../../src/core/humanoid.ts';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const IMG = join(process.cwd(), 'docs', 'images');
mkdirSync(IMG, { recursive: true });

const d = parseDesign(JSON.parse(readFileSync('designs/Planted.json', 'utf-8'))).design!;
const server = await createServer({ server: { port: 5192, strictPort: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 600 }, deviceScaleFactor: 1 });
await page.goto((server.resolvedUrls?.local[0] ?? 'http://localhost:5192/') + '?render');
await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 60000 });
const h = humanoidHeight(d.body);
const { hexToRgb } = await import('../../src/core/design.ts');
const colors = { skin: hexToRgb(d.palette.skin), shirt: hexToRgb(d.palette.shirt), pants: hexToRgb(d.palette.pants), shoes: hexToRgb(d.palette.shoes) };

// 그림 3장을 한 장으로: 각 스타일을 500×600 화면에 찍어 붙입니다.
await page.setViewportSize({ width: 500, height: 600 });
const shots: Buffer[] = [];
for (const style of ['clay', 'lowpolyPieces', 'lowpolyJoined']) {
  await page.evaluate((s) => (window as any).rigsmithBench.shot(s), {
    params: d.body, planted: d.plants, colors, helpers: true, style, motion: 'walk', time: 4.3, skeleton: false,
    yaw: 0.6, pitch: 0.12, distance: h * 1.75, target: [0, h * 0.5, 0],
  });
  shots.push(await page.locator('#view').screenshot());
}
// 붙이기와 스프라이트 자르기는 브라우저 캔버스로 합니다(이미지 라이브러리 없이).
const sheet = await page.evaluate((s) => (window as any).rigsmithBench.sprites(s), { design: { ...d, style: 'lowpolyPieces' } });
// tsx가 함수에 넣는 도우미(__name)가 브라우저에 없어서, 브라우저 쪽 코드는 문자열로 넘깁니다.
const COMPOSE = `async ({ shots, sheetPng, cell, rows }) => {
  const load = (b64) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = 'data:image/png;base64,' + b64; });
  const ims = await Promise.all(shots.map(load));
  const c = document.createElement('canvas');
  c.width = ims.reduce((a, im) => a + im.width, 0);
  c.height = ims[0].height;
  const g = c.getContext('2d');
  let x = 0;
  for (const im of ims) { g.drawImage(im, x, 0); x += im.width; }
  const styles = c.toDataURL('image/png').split(',')[1];
  const sp = await load(sheetPng);
  const pick = ['S', 'W', 'N', 'E'].map((dir) => rows.find((r) => r.clip === 'Walk' && r.direction === dir).y);
  const c2 = document.createElement('canvas');
  c2.width = sp.width;
  c2.height = pick.length * cell;
  const g2 = c2.getContext('2d');
  g2.fillStyle = '#e4e4e8';
  g2.fillRect(0, 0, c2.width, c2.height);
  pick.forEach((y, i) => g2.drawImage(sp, 0, y, sp.width, cell, 0, i * cell, sp.width, cell));
  return { styles, sprites: c2.toDataURL('image/png').split(',')[1] };
}`;
const out = await page.evaluate(([code, arg]) => (0, eval)(code)(arg), [COMPOSE, { shots: shots.map((b) => b.toString('base64')), sheetPng: sheet.png, cell: sheet.meta.cell, rows: sheet.meta.rows }] as const) as { styles: string; sprites: string };
const { writeFileSync } = await import('node:fs');
writeFileSync(join(IMG, '05-styles.png'), Buffer.from(out.styles, 'base64'));
writeFileSync(join(IMG, '06-sprites.png'), Buffer.from(out.sprites, 'base64'));
await browser.close();
await server.close();
console.log('docs/images/05-styles.png, 06-sprites.png');
