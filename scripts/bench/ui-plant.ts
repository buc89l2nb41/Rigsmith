// 본 심기 화면 흐름 확인: 몸 클릭 → 더하기 → 끝점 끌기 → 마디 수 바꾸기 → 지우기.
// 실제 마우스 입력으로 하고, 단계마다 스크린샷과 본 수를 남깁니다.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = join(process.cwd(), 'bench-out', 'ui-plant');

async function main() {
  mkdirSync(OUT, { recursive: true });
  const server = await createServer({ server: { port: 5184, strictPort: true }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ executablePath: CHROME, headless: false, args: ['--window-size=1296,800', '--window-position=40,40'] });
  const log: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto('http://localhost:5184/', { waitUntil: 'load' });
    await page.waitForFunction(() => 'rigsmithBench' in window);
    const boneCount = () => page.$$eval('#bone option', (o) => o.length - 1);
    // 회전을 멈추려고 빈 곳을 한 번 끕니다.
    await page.mouse.move(1100, 650); await page.mouse.down(); await page.mouse.move(1101, 650); await page.mouse.up();
    // 카메라를 정면에 맞춥니다(짧게 끌어 돌리기 없이 휠로 거리만 맞춤).
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(OUT, '0-start.png') });
    log.push(`시작 본 수: ${await boneCount()}`);

    // 머리 위쪽을 클릭합니다. 화면에서 머리 위치를 찾으려고 세로로 훑습니다.
    let picked = '';
    for (let y = 120; y < 260 && !picked; y += 6) {
      await page.mouse.click(640, y);
      const v = await page.$eval('#bone', (s) => (s as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');
      if (v && v !== '(없음)') picked = `${v} @y=${y}`;
    }
    log.push(`클릭으로 고른 본: ${picked}`);
    log.push(`더하기 버튼: ${await page.$eval('#plantAdd', (b) => `${b.textContent} disabled=${(b as HTMLButtonElement).disabled}`)}`);
    await page.click('#plantAdd');
    await page.waitForTimeout(100);
    log.push(`더한 뒤 본 수: ${await boneCount()}, 편집기 이름: ${await page.$eval('#plantEditor input[data-k="name"]', (i) => (i as HTMLInputElement).value).catch(() => '없음')}`);
    await page.screenshot({ path: join(OUT, '1-added.png') });

    // 끝점 위치를 화면 좌표로 얻어 끌어 봅니다.
    const tip = await page.evaluate(() => {
      const w = window as unknown as { rigsmithDebug?: { tipScreen: () => { x: number; y: number } | null } };
      return w.rigsmithDebug?.tipScreen() ?? null;
    });
    log.push(`끝점 화면 위치: ${tip ? `${tip.x.toFixed(0)},${tip.y.toFixed(0)}` : '없음'}`);
    if (tip) {
      const before = await page.$eval('#plantEditor input[data-k="length"]', (i) => (i as HTMLInputElement).value);
      await page.mouse.move(tip.x, tip.y);
      await page.mouse.down();
      for (let k = 1; k <= 10; k++) await page.mouse.move(tip.x + k * 8, tip.y - k * 6);
      await page.mouse.up();
      await page.waitForTimeout(100);
      const after = await page.$eval('#plantEditor input[data-k="length"]', (i) => (i as HTMLInputElement).value);
      log.push(`끌기 전후 길이(키 비율): ${before} → ${after}`);
      await page.screenshot({ path: join(OUT, '2-dragged.png') });
    }

    // 마디 수 8로
    await page.$eval('#plantEditor input[data-k="segments"]', (i) => { (i as HTMLInputElement).value = '8'; i.dispatchEvent(new Event('input')); });
    log.push(`마디 8개로 바꾼 뒤 본 수: ${await boneCount()}`);
    // 움직임: 고정 회전
    await page.selectOption('#plantEditor select[data-k="motion"]', 'spin');
    log.push(`움직임 바꾼 뒤 편집기 슬라이더: ${await page.$$eval('#plantEditor input[data-k^="m."]', (els) => els.map((e) => (e as HTMLInputElement).dataset.k).join(','))}`);
    await page.screenshot({ path: join(OUT, '3-edited.png') });
    await page.click('#plantEditor button[data-k="delete"]');
    log.push(`지운 뒤 본 수: ${await boneCount()}`);
    log.push(`오류: ${errors.join(' | ') || '없음'}`);
  } finally {
    await browser.close();
    await server.close();
  }
  console.log(log.join('\n'));
}

main().catch((e) => { console.error(e); process.exit(1); });
