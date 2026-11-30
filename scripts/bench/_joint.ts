// 관절 비교 화면을 여러 각도로 찍습니다(왼쪽 LBS 절반만). 인자: 태그 시험관절
import { chromium } from 'playwright-core';
const [tag, test] = [process.argv[2] ?? 'x', (process.argv[3] ?? 'elbow') as 'elbow' | 'knee'];
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: false });
const page = await browser.newPage({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });
await page.goto('http://localhost:5183/');
await page.waitForFunction(() => 'rigsmithDebug' in window);
await page.selectOption('#cmpTest', test);
if (process.argv[4] === 'plain') await page.evaluate(() => (window as any).rigsmithDebug.cmpHighlight(false));
if (process.argv[5]) await page.evaluate((sh) => (window as any).rigsmithDebug.helperShape(sh), process.argv[5]);
if (process.argv[6] === 'nohelpers') await page.click('#helpers');
await page.click('#cmpToggle');
await page.waitForTimeout(6000);
const tgt = test === 'elbow' ? [0.46, 1.4, 0.08] : [0.096, 0.47, -0.08];
const views: [string, number, number, number][] = test === 'elbow'
  ? [['top', 0, 1.25, 0.5], ['front', 0.2, 0.15, 0.5], ['back', Math.PI, 0.3, 0.5], ['below', 0.2, -0.9, 0.5]]
  : [['side', Math.PI / 2, 0.05, 0.75], ['front', 0.3, 0.1, 0.75], ['back', Math.PI + 0.3, 0.2, 0.75], ['otherside', -Math.PI / 2, 0.05, 0.75]];
for (const [n, yaw, pitch, d] of views) {
  await page.evaluate(([yaw, pitch, d, t]) => (window as any).rigsmithDebug.camera({ yaw, pitch, distance: d, target: t }), [yaw, pitch, d, tgt] as const);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `bench-out/elbow/j_${tag}_${test}_${n}.png`, clip: { x: 260, y: 0, width: 570, height: 800 } });
}
console.log(tag, test, ((await page.$eval('#cmpStats', (e) => e.textContent)) ?? '').replace(/.*°/, ''));
await browser.close();
