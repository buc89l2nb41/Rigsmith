// npm run sprites -- <설계.json> [--style clay|lowpolyPieces|lowpolyJoined] [--cell 128] [--dirs 8|4] [--out 폴더]
// 설계 JSON으로 스프라이트 시트(PNG)와 칸 정보(JSON)를 만듭니다. 그림은 headless Chrome(GPU)으로 그립니다.
// 결과: <out>/<이름>_sprites.png, <이름>_sprites.json (기본 out/)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { parseDesign } from '../src/core/design.ts';
import { STYLES, type Style } from '../src/core/lowpoly.ts';

const CHROME = process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export async function makeSpriteFiles(designInput: unknown, outDir: string, opts: { style?: Style; cell?: number; directions?: 4 | 8 } = {}) {
  const p = parseDesign(designInput);
  if (!p.design) throw new Error('설계 형식이 틀렸습니다:\n' + p.errors.map((x) => `- ${x}`).join('\n'));
  const d = { ...p.design, style: opts.style ?? p.design.style };
  const server = await createServer({ server: { port: 5191, strictPort: false }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5191/';
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await page.goto(url + '?render');
    await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 60000 });
    const options: Record<string, unknown> = {};
    if (opts.cell) options.cell = opts.cell;
    if (opts.directions) options.directions = opts.directions;
    const r = await page.evaluate((s) => (window as any).rigsmithBench.sprites(s), { design: d, options });
    mkdirSync(outDir, { recursive: true });
    const png = join(outDir, `${d.name}_sprites.png`);
    const json = join(outDir, `${d.name}_sprites.json`);
    writeFileSync(png, Buffer.from(r.png, 'base64'));
    writeFileSync(json, JSON.stringify(r.meta, null, 2) + '\n');
    return { png, json, meta: r.meta, seconds: r.seconds as number };
  } finally {
    await browser.close();
    await server.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
  const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  if (!file) { console.error('사용법: npm run sprites -- <설계.json> [--style clay|lowpolyPieces|lowpolyJoined] [--cell 128] [--dirs 8|4] [--out 폴더]'); process.exit(2); }
  const style = opt('style') as Style | undefined;
  if (style && !STYLES.includes(style)) { console.error(`--style은 ${STYLES.join(', ')} 중 하나입니다.`); process.exit(2); }
  const r = await makeSpriteFiles(JSON.parse(readFileSync(file, 'utf-8')), opt('out') ?? 'out', {
    style, cell: opt('cell') ? Number(opt('cell')) : undefined, directions: opt('dirs') === '4' ? 4 : opt('dirs') === '8' ? 8 : undefined,
  });
  console.log(`${r.png} (${r.meta.image.width}×${r.meta.image.height}, 칸 ${r.meta.cell}px, ${r.meta.rows.length}줄, ${r.seconds.toFixed(1)}s)\n${r.json}`);
}
