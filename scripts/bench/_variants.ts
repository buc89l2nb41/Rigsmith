import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: false });
const out: string[] = [];
for (const [tag, helpers, shape] of [['peak', true, 'peak'], ['spread', true, 'spread'], ['none', false, 'peak']] as const) {
  for (const test of ['elbow', 'knee'] as const) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });
    await page.goto('http://localhost:5183/');
    await page.waitForFunction(() => 'rigsmithDebug' in window);
    await page.evaluate((sh) => (window as any).rigsmithDebug.helperShape(sh), shape);
    if (!helpers) await page.click('#helpers');
    await page.selectOption('#cmpTest', test);
    await page.click('#cmpToggle');
    await page.waitForTimeout(6000);
    const camv = test === 'elbow' ? { yaw: 0, pitch: 1.2, distance: 0.55, target: [0.46, 1.42, 0.08] } : { yaw: Math.PI / 2, pitch: 0.1, distance: 0.75, target: [0.096, 0.45, -0.05] };
    await page.evaluate((c) => (window as any).rigsmithDebug.camera(c), camv);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `bench-out/elbow/v_${tag}_${test}.png`, clip: { x: 260, y: 0, width: 570, height: 800 } });
    const st = (await page.$eval('#cmpStats', (e) => e.textContent)) ?? '';
    out.push(`${tag} ${test}: ${st.replace(/.*°/, '')}`);
    await page.close();
  }
}
console.log(out.join('\n'));
await browser.close();
