// 확인용 스크린샷. 개발 서버 + 설치된 Chrome(창 모드, GPU)으로 정해진 장면을 찍어 bench-out/shots/에 둡니다.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { EXAMPLE_BODIES, EXAMPLE_PLANTS } from '../../src/core/examples.ts';
import type { PlantSpec } from '../../src/core/planted.ts';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = join(process.cwd(), 'bench-out', 'shots');

type Vec3 = [number, number, number];
interface Shot { height?: number; helpers?: boolean; compare?: 'elbow' | 'knee' | 'armDown'; compareAmount?: number; motion?: 'still' | 'breathe' | 'walk'; time?: number; armsDown?: number; planted?: PlantSpec[]; name: string; params?: Record<string, number | undefined>; mode?: 'surface' | 'weight'; bone?: string; skeleton?: boolean; yaw?: number; pitch?: number; distance?: number; target?: Vec3 }

const shots: Shot[] = [
  { name: '01-front', yaw: 0, pitch: 0.05 },
  { name: '02-three-quarter-skeleton', yaw: 0.6, skeleton: true },
  { name: '03-weight-upperarm', mode: 'weight', bone: 'LeftUpperArm', yaw: 0.25, skeleton: true },
  { name: '04-weight-chest', mode: 'weight', bone: 'Chest', yaw: 0.6 },
  { name: '05-hand-closeup', yaw: 0.3, pitch: 0.7, distance: 0.55, target: [0.78, 1.42, 0] },
  { name: '06-hand-weight-index', mode: 'weight', bone: 'LeftIndexProximal', yaw: 0.3, pitch: 0.7, distance: 0.55, target: [0.78, 1.42, 0], skeleton: true },
  { name: '09-hand-front', yaw: 1.2, pitch: 0.15, distance: 0.5, target: [0.8, 1.4, 0.02] },
  { name: '10-hand-under', yaw: 0.4, pitch: -0.35, distance: 0.55, target: [0.78, 1.42, 0] },
  { name: '11-hand-spread-thick', params: { fingerThickness: 0.029, fingerSpread: 20 }, yaw: 0.3, pitch: 0.7, distance: 0.6, target: [0.8, 1.42, 0] },
  { name: '12-planted-back', planted: EXAMPLE_PLANTS, yaw: 2.6, pitch: 0.15, skeleton: true },
  { name: '13-planted-side', planted: EXAMPLE_PLANTS, yaw: 1.5, pitch: 0.1 },
  { name: '14-planted-weight-tail', planted: EXAMPLE_PLANTS, mode: 'weight', bone: 'Tail_3', yaw: 2.2, pitch: 0.2, distance: 1.6, target: [0, 0.8, -0.2] },
  { name: '15-planted-head', planted: EXAMPLE_PLANTS, yaw: 0.8, pitch: 0.1, distance: 0.9, target: [0, 1.55, 0], skeleton: true },
  { name: '16-arms-down', armsDown: 1, yaw: 0.3, skeleton: true },
  { name: '17-walk-a', motion: 'walk', time: 3.0, planted: EXAMPLE_PLANTS, yaw: 1.4, pitch: 0.08, skeleton: true },
  { name: '18-walk-b', motion: 'walk', time: 3.275, planted: EXAMPLE_PLANTS, yaw: 1.4, pitch: 0.08 },
  { name: '19-walk-front', motion: 'walk', time: 3.4, planted: EXAMPLE_PLANTS, yaw: 0.5, pitch: 0.1 },
  { name: '20-compare-elbow-nohelper', compare: 'elbow', helpers: false },
  { name: '20-compare-elbow', compare: 'elbow' },
  { name: '21-compare-knee-nohelper', compare: 'knee', helpers: false },
  { name: '21-compare-knee', compare: 'knee' },
  { name: '22-compare-armdown', compare: 'armDown' },
  { name: '23-planted-bighead', planted: EXAMPLE_PLANTS, params: { headHeight: 0.4 }, yaw: 0.8, pitch: 0.1, distance: 1.4, target: [0, 1.45, 0], skeleton: true },
  { name: '24-planted-thick', planted: EXAMPLE_PLANTS, params: { torsoDepth: 0.35 }, yaw: 2.2, pitch: 0.15, distance: 2.2, target: [0, 0.9, 0] },
  { name: '25-height-160', height: 1.6, yaw: 0.5, distance: 3.6, target: [0, 1.0, 0] },
  { name: '26-height-220', height: 2.2, yaw: 0.5, distance: 3.6, target: [0, 1.0, 0] },
  { name: '27-long-legs', params: EXAMPLE_BODIES[3].params, yaw: 0.5, distance: 3.6, target: [0, 1.0, 0] },
  { name: '28-long-neck', params: EXAMPLE_BODIES[4].params, yaw: 0.5, distance: 3.2, target: [0, 1.0, 0] },
  { name: '07-stocky', params: EXAMPLE_BODIES[1].params, yaw: 0.5, distance: 2.6, target: [0, 0.7, 0] },
  { name: '08-tall-thin', params: EXAMPLE_BODIES[2].params, yaw: 0.5, distance: 3.8, target: [0, 1.1, 0] },
];

async function main() {
  mkdirSync(OUT, { recursive: true });
  const server = await createServer({ server: { port: 5184, strictPort: true }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ executablePath: CHROME, headless: false, args: ['--window-size=1296,800', '--window-position=40,40'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto('http://localhost:5184/', { waitUntil: 'load' });
    await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 15000 });
    for (const s of shots) {
      await page.evaluate((x) => window.rigsmithBench.shot(x), s);
      await page.screenshot({ path: join(OUT, `${s.name}.png`) });
    }
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(`${shots.length}장 → ${OUT}`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
