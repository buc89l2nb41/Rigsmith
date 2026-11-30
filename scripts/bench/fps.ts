// 레이마칭 fps 측정. Vite 개발 서버를 띄우고, 설치된 Chrome을 창 모드로 열어(GPU 사용) 부품 수·해상도별로 잽니다.
// vsync와 프레임 제한을 끄는 플래그를 줘서 프레임 간격이 60Hz에 묶이지 않게 합니다.
// GPU 시간은 EXT_disjoint_timer_query_webgl2로 잽니다(드로 호출 하나의 GPU 시간).
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = join(process.cwd(), 'bench-out');
const SECONDS = Number(process.env.BENCH_SECONDS ?? 3);

interface Case { parts: number; creatures: number; scale: number; seconds: number }

const cases: Case[] = [];
for (const scale of [1, 0.5]) for (const parts of [16, 32, 48, 64, 96, 128]) cases.push({ parts, creatures: 1, scale, seconds: SECONDS });
for (const scale of [1, 0.5]) cases.push({ parts: 96, creatures: 3, scale, seconds: SECONDS });

async function main() {
  mkdirSync(OUT, { recursive: true });
  const server = await createServer({ server: { port: 5184, strictPort: true }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: false,
    args: ['--disable-gpu-vsync', '--disable-frame-rate-limit', '--window-size=1296,800', '--window-position=40,40'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto('http://localhost:5184/', { waitUntil: 'load' });
    await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 15000 });
    if (errors.length) throw new Error(errors.join('\n'));

    // 눈으로 볼 스크린샷 (부품 40개, 1개, 배율 1)
    await page.evaluate(() => window.rigsmithBench.pose({ parts: 40, creatures: 1, scale: 1, seconds: 0 }, 0.5));
    await page.screenshot({ path: join(OUT, 'shot-40parts.png') });
    await page.evaluate(() => window.rigsmithBench.pose({ parts: 96, creatures: 3, scale: 1, seconds: 0 }, 0.3));
    await page.screenshot({ path: join(OUT, 'shot-96parts-3.png') });

    const gpu = await page.evaluate(() => window.rigsmithBench.gpu());
    const hasTimer = await page.evaluate(() => window.rigsmithBench.hasTimer());
    const results = await page.evaluate((cs) => window.rigsmithBench.run(cs), cases);
    if (errors.length) throw new Error(errors.join('\n'));

    const env = {
      date: new Date().toISOString(),
      cpu: os.cpus()[0]?.model.trim(),
      ramGB: Math.round(os.totalmem() / 2 ** 30),
      os: `${os.type()} ${os.release()}`,
      browser: `Chrome ${browser.version()}`,
      webglRenderer: gpu,
      gpuTimer: hasTimer,
      flags: '--disable-gpu-vsync --disable-frame-rate-limit',
      viewport: '1280x720, deviceScaleFactor 1',
      secondsPerCase: SECONDS,
    };
    writeFileSync(join(OUT, 'fps.json'), JSON.stringify({ env, results }, null, 2));

    const f = (x: number | null, d = 2) => (x === null ? '—' : x.toFixed(d));
    const lines = [
      '# 레이마칭 fps 측정',
      '',
      `- 날짜: ${env.date}`,
      `- 환경: ${env.cpu}, RAM ${env.ramGB}GB, ${env.os}, ${env.browser}`,
      `- WebGL 렌더러: ${env.webglRenderer}`,
      `- 조건: 창 ${env.viewport}, ${env.flags}, 경우마다 ${SECONDS}초`,
      '- 장면: fps 측정용 부품 배치(몸통 + 머리 + 팔다리 사슬), 바닥과 그림자 포함, 카메라가 천천히 돕니다',
      '',
      '- 프레임 시간: 그리기 + 1픽셀 읽기(GPU가 끝날 때까지 기다림)의 CPU 쪽 시간입니다. fps는 이 값의 중앙값으로 셉니다.',
      '- GPU 시간: 타이머 확장으로 잰 드로 호출 하나의 GPU 시간입니다.',
      '',
      '| 부품 | 생물 | 렌더 해상도 | 프레임 수 | 프레임 중앙값(ms) | 프레임 p95(ms) | fps(중앙값) | GPU 중앙값(ms) | GPU p95(ms) |',
      '|---:|---:|---|---:|---:|---:|---:|---:|---:|',
      ...results.map((r) =>
        `| ${r.parts} | ${r.creatures} | ${r.width}×${r.height} | ${r.frames} | ${f(r.frameMsMedian)} | ${f(r.frameMsP95)} | ${f(r.fpsFromFrames, 0)} | ${f(r.gpuMsMedian)} | ${f(r.gpuMsP95)} |`),
      '',
    ];
    writeFileSync(join(OUT, 'fps.md'), lines.join('\n'));
    console.log(lines.join('\n'));
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
