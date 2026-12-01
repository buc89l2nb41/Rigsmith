// npm run photo-to-design -- <사진> --name <영문이름> [--base 설계.json] [--faces 50000] [--res 512] [--close 2] [--keep-server] [--out 폴더]
// 사진 한 장 → 생성 메시 → Rigsmith 설계(style "generated")
//  1. 배경 지우기(단색·그라데이션 배경). 이미 투명한 PNG면 그대로 씁니다.
//  2. 이 PC의 TRELLIS.2(설치본, 로컬 전용)에 넣어 GLB를 받습니다. 서버가 꺼져 있으면 켜고, 끝나면 끕니다(--keep-server면 둠).
//  3. import-mesh와 같은 순서로 원본 메시·설계 JSON을 씁니다.
// 유료 API를 부르지 않습니다. TRELLIS 설치 폴더는 TRELLIS_ROOT(기본 D:\TRELLIS2-stableprojectorz)입니다.
import './lib/node-source.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { parseDesign } from '../src/core/design.ts';
import { cutoutBackground, ensureTrellis, importGenerated, runTrellis } from './lib/generated-pipeline.ts';

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const photo = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const name = opt('name');
if (!photo || !name) { console.error('사용법: npm run photo-to-design -- <사진> --name <영문이름> [--base 설계.json] [--faces 50000] [--res 512] [--close 2] [--keep-server] [--out 폴더]'); process.exit(2); }
const out = resolve(opt('out') ?? join('library', name));
mkdirSync(out, { recursive: true });
const t0 = performance.now();
try {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const cut = await cutoutBackground(await browser.newPage(), new Uint8Array(readFileSync(photo)), basename(photo)).finally(() => browser.close());
  const cutFile = join(out, `${name}_cutout.png`);
  writeFileSync(cutFile, cut.png);
  console.log(cut.already ? '이미 투명한 그림이라 배경 지우기를 건너뜁니다.' : `배경을 지웠습니다(남은 픽셀 ${cut.kept.toLocaleString()}). ${cutFile}`);
  const server = await ensureTrellis(join(out, 'trellis-server.log'), undefined, console.log);
  const genFile = join(out, `${name}_trellis.glb`);
  try {
    const g = await runTrellis(cutFile, genFile, Number(opt('faces') ?? 50000), opt('res') ?? '512');
    console.log(`TRELLIS ${g.seconds}`);
  } finally {
    if (!args.includes('--keep-server') && server.started) { server.stop(); console.log('TRELLIS 서버를 껐습니다.'); }
  }
  const base = opt('base') ? parseDesign(JSON.parse(readFileSync(opt('base')!, 'utf-8'))).design ?? undefined : undefined;
  const r = importGenerated(new Uint8Array(readFileSync(genFile)), genFile, { name, base, close: opt('close') !== undefined ? Number(opt('close')) : undefined, outDir: out });
  console.log(`다시 뽑기: ${r.rawTriangles.toLocaleString()} → ${r.stats.triangles.toLocaleString()} 삼각형, 덩어리 ${r.stats.components}, 부피 ${r.stats.volumeL.toFixed(1)}L`);
  console.log(`쓴 파일: ${r.sourceFile}, ${r.designFile}`);
  console.log(`전체 ${((performance.now() - t0) / 1000).toFixed(0)}초. 다음: npm run design -- check ${r.designFile} --full`);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
