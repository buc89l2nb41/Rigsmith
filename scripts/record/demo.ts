// 1단계 중간 영상(약 20초)과 스크린샷 4장을 실제 화면에서 찍습니다.
// 조작은 자동 입력(Playwright)입니다. README에 그렇게 적습니다. 그림을 꾸며 만든 장면은 없습니다.
// 결과: docs/images/demo-stage1.mp4, docs/images/*.png
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { createServer } from 'vite';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FFMPEG = process.env.FFMPEG_PATH ?? 'D:/Cursor/SpriteGen/node_modules/ffmpeg-static/ffmpeg.exe';
const IMG = join(process.cwd(), 'docs', 'images');
const TMP = join(process.cwd(), 'bench-out', 'record');
const W = 1280, H = 720;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function slide(page: Page, sel: string, from: number, to: number, ms: number) {
  const steps = Math.max(2, Math.round(ms / 40));
  for (let i = 0; i <= steps; i++) {
    const v = from + ((to - from) * i) / steps;
    await page.$eval(sel, (el, x) => { (el as HTMLInputElement).value = String(x); el.dispatchEvent(new Event('input')); }, v);
    await sleep(ms / steps);
  }
}
/** 비율 패널의 n번째 슬라이더(0 = 키) */
const param = (n: number) => `#params label:nth-of-type(${n + 1}) input`;

async function main() {
  mkdirSync(IMG, { recursive: true });
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  const server = await createServer({ server: { port: 5190, strictPort: true }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ executablePath: CHROME, headless: false, args: [`--window-size=${W + 16},${H + 120}`] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir: TMP, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  await page.goto('http://localhost:5190/');
  await page.waitForFunction(() => 'rigsmithDebug' in window);
  const cam = (c: Record<string, unknown>) => page.evaluate((x) => (window as any).rigsmithDebug.camera(x), c);
  await cam({ yaw: 0.45, pitch: 0.1, distance: 3.4, target: [0, 0.95, 0] });
  await page.$eval('#panel', (el) => { el.scrollTop = 0; });
  await sleep(800);
  await page.screenshot({ path: join(IMG, '01-clay.png') });

  // 장면 1 (0~6초): 키와 부위 길이 — 몸이 확대되지 않고 길어집니다.
  await page.$eval('#params', (el) => el.scrollIntoView({ block: 'center' }));
  await slide(page, param(0), 1.75, 2.15, 1500);
  await slide(page, param(0), 2.15, 1.5, 1500);
  await slide(page, param(0), 1.5, 1.75, 700);
  await slide(page, param(1), 0.84, 1.1, 800);   // 다리만
  await slide(page, param(3), 0.0875, 0.2, 800); // 목만
  await slide(page, param(3), 0.2, 0.0875, 400);
  await slide(page, param(1), 1.1, 0.84, 400);

  // 장면 2 (6~10초): 웨이트 보기 — 몸을 클릭해 본을 고르면 그 본이 움직이는 범위가 색으로 보입니다.
  await page.$eval('#panel', (el) => { el.scrollTop = 0; });
  await page.click('#mode button[data-mode="weight"]');
  await cam({ yaw: 0.25, pitch: 0.15, distance: 2.2, target: [0.25, 1.3, 0] });
  for (const bone of ['LeftUpperArm', 'LeftLowerArm', 'Chest', 'LeftUpperLeg']) {
    await page.selectOption('#bone', { label: bone });
    await sleep(900);
  }
  await page.screenshot({ path: join(IMG, '02-weights.png') });
  await page.click('#mode button[data-mode="surface"]');

  // 장면 3 (10~16초): LBS·DQS 비교 — 팔꿈치를 굽히고, 관절 보조 본을 끄고 켭니다.
  await page.$eval('#cmpToggle', (el) => el.scrollIntoView({ block: 'center' }));
  await page.click('#cmpToggle');
  await page.waitForFunction(() => /LBS/.test(document.getElementById('cmpStats')?.textContent ?? ''), null, { timeout: 30000 });
  await cam({ yaw: 0, pitch: 1.15, distance: 1.1, target: [0.48, 1.39, 0.08] });
  await slide(page, '#cmpAmt', 0, 1, 1500);
  await page.click('#helpers');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: join(IMG, '03-lbs-dqs-no-helpers.png') });
  await page.click('#helpers');
  await page.waitForTimeout(3500);
  await page.click('#cmpToggle');

  // 장면 4 (16~20초): 설계 검사 판정
  await cam({ yaw: 0.45, pitch: 0.1, distance: 3.4, target: [0, 0.95, 0] });
  await page.$eval('#designCheck', (el) => el.scrollIntoView({ block: 'center' }));
  await page.click('#designCheck');
  await page.waitForFunction(() => !document.getElementById('designCheck')!.hasAttribute('disabled'), null, { timeout: 60000 });
  await sleep(1500);
  await page.screenshot({ path: join(IMG, '04-check.png') });

  await ctx.close();
  await browser.close();
  await server.close();
  const webm = readdirSync(TMP).find((f) => f.endsWith('.webm'));
  if (!webm) throw new Error('녹화 파일이 없습니다.');
  renameSync(join(TMP, webm), join(TMP, 'raw.webm'));
  execFileSync(FFMPEG, ['-y', '-i', join(TMP, 'raw.webm'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22', '-r', '30', '-movflags', '+faststart', join(IMG, 'demo-stage1.mp4')], { stdio: 'ignore' });
  console.log('docs/images/demo-stage1.mp4 와 스크린샷 4장');
}

main().catch((e) => { console.error(e); process.exit(1); });
