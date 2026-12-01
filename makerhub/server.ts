// Rigsmith MakerHub 플러그인: stdio MCP 서버(약속 contract 1). 포트를 열지 않습니다.
// 도구 8개(모두 무료): design_schema, check_design, render_design, export_glb, export_sprites, generation_guide, import_mesh, photo_to_design
// 규칙: 스키마에 .default()를 쓰지 않습니다(기본값은 코드에서 채움). 표준 출력에는 MCP 메시지만 씁니다(기록은 log()).
// 무거운 계산은 워커 스레드(tasks.ts)에서 돌리고, 취소하면 스레드를 끊습니다.
// 그림은 빌드된 화면(dist/)을 headless Chrome이 읽게 하되, 요청을 가로채 파일로 넘겨 포트를 열지 않습니다.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { HUB_MODE, OUTPUT_DIR, PluginError, log, runJob } from './hub.ts';
import type { Extra, Job } from './hub.ts';
import { defaultDesign, designFraming, designSchemaText, parseDesign, serializeDesign } from '../src/core/design.ts';
import { generationGuide } from '../src/core/genPrompt.ts';
import { cutoutBackground, ensureTrellis, runTrellis } from '../scripts/lib/generated-pipeline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const server = new McpServer({ name: 'rigsmith', version: '0.1.0' });

const designField = z.union([z.string(), z.record(z.string(), z.unknown())]).describe('Rigsmith 설계 JSON(객체 또는 문자열). 형식은 design_schema 도구가 알려 줍니다. 빠진 값은 기본 사람(키 1.75m)으로 채웁니다.');

/** 워커 스레드에서 작업을 돌립니다. 취소 신호가 오면 스레드를 끊고 cancelled로 끝냅니다. */
function runTask<T>(job: Job, data: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    if (job.signal.aborted) return reject(new PluginError('cancelled', '취소했습니다.'));
    const w = new Worker(new URL('./tasks.ts', import.meta.url), { workerData: data });
    const onAbort = () => { void w.terminate(); reject(new PluginError('cancelled', '취소했습니다.')); };
    job.signal.addEventListener('abort', onAbort, { once: true });
    w.once('message', (m) => { job.signal.removeEventListener('abort', onAbort); void w.terminate(); resolve(m as T); });
    w.once('error', (e: Error) => { job.signal.removeEventListener('abort', onAbort); reject(new PluginError('internal', e.message, true)); });
  });
}

/** 설계 형식만 먼저 봅니다(틀리면 계산 전에 bad_input). */
function parseOrThrow(design: unknown) {
  const p = parseDesign(design);
  if (!p.design) throw new PluginError('bad_input', '설계 형식이 맞지 않습니다: ' + p.errors.join(' '));
  return p.design;
}

// ---------- design_schema ----------
const schemaShape = {};
server.registerTool('design_schema', {
  title: '설계 형식 보기',
  description: 'Rigsmith 설계 JSON의 형식, 매개변수 범위, 본 이름을 schema.md로, 기본 예시를 example.json으로 씁니다. 설계를 쓰기 전에 먼저 봅니다. 돈이 들지 않습니다.',
  inputSchema: schemaShape,
}, (args, extra) => runJob({ tool: 'design_schema', args, extra: extra as unknown as Extra, paid: false, schema: z.object(schemaShape) }, async (job) => {
  await job.progress(0, 1, '형식 설명을 쓰는 중입니다');
  writeFileSync(path.join(job.dir, 'schema.md'), designSchemaText() + '\n');
  job.files.push('schema.md');
  writeFileSync(path.join(job.dir, 'example.json'), serializeDesign(defaultDesign('Example')));
  job.files.push('example.json');
  await job.progress(1, 1, '끝났습니다');
  return { files: ['schema.md', 'example.json'] };
}));

// ---------- check_design ----------
const checkShape = {
  design: designField,
  level: z.enum(['fast', 'full']).optional().describe('fast(1~3초, 기본): 형식·사람형 규칙·뼈 끊김·손가락 분리·웨이트. full(약 80초): GLB를 실제로 내보내 덩어리·손가락 틈·웨이트·결정성까지'),
};
server.registerTool('check_design', {
  title: '설계 검사',
  description: '설계 JSON을 검사기로 판정하고 report.md(사람용)와 report.json(항목별 결과)을 씁니다. 반려되면 고칠 수 있는 이유를 적습니다. 반려도 작업 자체는 성공(status done)이며, 판정은 report.json의 ok로 봅니다. 돈이 들지 않습니다.',
  inputSchema: checkShape,
}, (args, extra) => runJob({ tool: 'check_design', args, extra: extra as unknown as Extra, paid: false, schema: z.object(checkShape) }, async (job) => {
  const level = args.level ?? 'fast';
  await job.progress(0, 1, level === 'full' ? '전체 검사 중입니다(약 80초)' : '빠른 검사 중입니다');
  const r = await runTask<{ ok: boolean; report?: Record<string, unknown>; markdown?: string; code?: string; message?: string }>(job, { kind: 'check', design: args.design, level });
  if (!r.ok) throw new PluginError(r.code ?? 'internal', r.message ?? '검사 실패');
  writeFileSync(path.join(job.dir, 'report.md'), r.markdown + '\n');
  job.files.push('report.md');
  writeFileSync(path.join(job.dir, 'report.json'), JSON.stringify(r.report, null, 2) + '\n');
  job.files.push('report.json');
  await job.progress(1, 1, (r.report as { ok: boolean }).ok ? '통과입니다' : '반려입니다');
  return { files: ['report.md', 'report.json'] };
}));

// ---------- render_design ----------
const VIEWS: Record<string, { yaw: number; pitch: number }> = {
  front: { yaw: 0, pitch: 0.08 }, 'three-quarter': { yaw: 0.6, pitch: 0.12 }, side: { yaw: Math.PI / 2, pitch: 0.08 }, back: { yaw: Math.PI, pitch: 0.1 },
};
const renderShape = {
  design: designField,
  view: z.enum(['front', 'three-quarter', 'side', 'back']).optional().describe('보는 방향(기본 three-quarter)'),
  mode: z.enum(['surface', 'weight']).optional().describe('surface(기본): 클레이 표면, weight: bone의 웨이트를 색으로'),
  bone: z.string().optional().describe('mode가 weight일 때 볼 본 이름(예: LeftUpperArm)'),
};
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
const DIST = path.join(ROOT, 'dist');
const ORIGIN = 'http://rigsmith.invalid';
let pagePromise: Promise<import('playwright-core').Page> | null = null;
let browserRef: import('playwright-core').Browser | null = null;

/** 빌드된 화면을 포트 없이 띄웁니다: 브라우저의 모든 요청을 가로채 dist/ 파일로 답합니다. */
function getPage() {
  if (!pagePromise) {
    pagePromise = (async () => {
      if (!existsSync(path.join(DIST, 'index.html'))) throw new PluginError('internal', '빌드된 화면(dist/)이 없습니다. 설치 명령(npm install && npm run build)을 다시 실행해 주세요.');
      const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
      if (!existsSync(chrome)) throw new PluginError('internal', `Chrome을 찾지 못했습니다(${chrome}). CHROME_PATH 환경 변수로 chrome.exe 경로를 알려 주세요.`);
      const { chromium } = await import('playwright-core');
      browserRef = await chromium.launch({ executablePath: chrome, headless: true });
      const page = await browserRef.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1 });
      await page.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.origin !== ORIGIN) return route.abort();
        const rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
        const file = path.join(DIST, rel);
        if (!file.startsWith(DIST) || !existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
        await route.fulfill({ status: 200, contentType: MIME[path.extname(file)] ?? 'application/octet-stream', body: readFileSync(file) });
      });
      await page.goto(`${ORIGIN}/?render`);
      await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 30000 });
      return page;
    })();
    pagePromise.catch(() => { pagePromise = null; });
  }
  return pagePromise;
}

server.registerTool('render_design', {
  title: '설계 그림',
  description: '설계를 그려 render.png(900×900)를 씁니다. 스타일은 설계의 style(클레이, 도형풍 조각·이은)을 따릅니다. 첫 그림은 headless Chrome을 띄우느라 15초 안팎 걸립니다. 이 PC에 Chrome이 있어야 합니다. 돈이 들지 않습니다.',
  inputSchema: renderShape,
}, (args, extra) => runJob({ tool: 'render_design', args, extra: extra as unknown as Extra, paid: false, schema: z.object(renderShape) }, async (job) => {
  const d = parseOrThrow(args.design);
  await job.progress(0, 2, '그림 준비 중입니다');
  const page = await getPage();
  if (job.signal.aborted) throw new PluginError('cancelled', '취소했습니다.');
  await job.progress(1, 2, '그리는 중입니다');
  const v = VIEWS[args.view ?? 'three-quarter'];
  const f = designFraming(d);
  await page.evaluate((s) => (window as unknown as { rigsmithBench: { shot: (x: unknown) => Promise<void> } }).rigsmithBench.shot(s), {
    design: d, mode: args.mode ?? 'surface', bone: args.bone, skeleton: false,
    yaw: v.yaw, pitch: v.pitch, distance: f.distance, target: f.target,
  });
  const png = await page.locator('#view').screenshot();
  writeFileSync(path.join(job.dir, 'render.png'), png);
  job.files.push('render.png');
  await job.progress(2, 2, '끝났습니다');
  return { files: ['render.png'] };
}));

// ---------- export_glb ----------
const exportShape = { design: designField };
server.registerTool('export_glb', {
  title: 'GLB 내보내기',
  description: '설계를 빠른 검사한 뒤, 통과하면 GLB 두 판을 씁니다. <이름>.glb(관절 보조 본 있음: 툴이 구운 Walk·Breathe 클립용)와 <이름>_noHelpers.glb(엔진에서 다른 사람형 클립을 옮겨 붙일 때)이고, design.json·report.md도 함께 씁니다. 반려되면 bad_input으로 끝납니다. 20~40초 걸리고 돈이 들지 않습니다.',
  inputSchema: exportShape,
}, (args, extra) => runJob({ tool: 'export_glb', args, extra: extra as unknown as Extra, paid: false, schema: z.object(exportShape) }, async (job) => {
  parseOrThrow(args.design);
  await job.progress(0, 1, '메시를 뽑고 GLB를 만드는 중입니다(20~40초)');
  const r = await runTask<{ ok: boolean; code?: string; message?: string; markdown?: string; designJson?: string; files?: { name: string; bytes: Uint8Array }[] }>(job, { kind: 'export', design: args.design });
  if (r.markdown) { writeFileSync(path.join(job.dir, 'report.md'), r.markdown + '\n'); job.files.push('report.md'); }
  if (!r.ok) throw new PluginError(r.code ?? 'internal', r.message ?? '내보내기 실패');
  for (const f of r.files!) { writeFileSync(path.join(job.dir, f.name), f.bytes); job.files.push(f.name); }
  writeFileSync(path.join(job.dir, 'design.json'), r.designJson!);
  job.files.push('design.json');
  await job.progress(1, 1, '끝났습니다');
  return { files: [...job.files] };
}));

// ---------- generation_guide ----------
const guideShape = { design: designField };
server.registerTool('generation_guide', {
  title: '생성 가이드',
  description: '설계를 바탕으로 이미지 생성과 3D 생성(이미지 → 메시)에 넣을 영어 요청 문장·피할 것·주의사항·권장 설정을 guide.md, prompt.json으로 쓰고, 기준 그림(클레이 정면·옆면) ref_front.png, ref_side.png를 씁니다. 생성 AI는 부르지 않습니다. 돈이 들지 않습니다.',
  inputSchema: guideShape,
}, (args, extra) => runJob({ tool: 'generation_guide', args, extra: extra as unknown as Extra, paid: false, schema: z.object(guideShape) }, async (job) => {
  const d = { ...parseOrThrow(args.design), style: 'clay' as const };
  await job.progress(0, 2, '요청 문장을 쓰는 중입니다');
  const g = generationGuide(d);
  writeFileSync(path.join(job.dir, 'guide.md'), g.markdown);
  writeFileSync(path.join(job.dir, 'prompt.json'), JSON.stringify({ name: g.name, template: g.template, imagePrompts: g.imagePrompts, negative: g.negative, meshSettings: g.meshSettings, notes: g.notes }, null, 2) + '\n');
  job.files.push('guide.md', 'prompt.json');
  await job.progress(1, 2, '기준 그림을 그리는 중입니다');
  const page = await getPage();
  const f = designFraming(d);
  for (const [nm, yaw] of [['ref_front.png', 0], ['ref_side.png', -Math.PI / 2]] as const) {
    await page.evaluate((s) => (window as unknown as { rigsmithBench: { shot: (x: unknown) => Promise<void> } }).rigsmithBench.shot(s), { design: d, skeleton: false, motion: 'still', yaw, pitch: 0.03, distance: f.distance, target: f.target });
    writeFileSync(path.join(job.dir, nm), await page.locator('#view').screenshot());
    job.files.push(nm);
  }
  await job.progress(2, 2, '끝났습니다');
  return { files: [...job.files] };
}));

// ---------- import_mesh / photo_to_design (생성 메시) ----------
/** 입력 파일 경로: 절대 경로 또는 Rigsmith 폴더 기준 */
function inputFile(p: string, what: string): string {
  const f = path.isAbsolute(p) ? p : path.resolve(ROOT, p);
  if (!existsSync(f)) throw new PluginError('bad_input', `${what} 파일을 찾지 못했습니다: ${p}`);
  return f;
}
const nameField = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/).describe('영문 이름(파일 이름). 영문자로 시작하는 영문·숫자·밑줄');
const baseField = designField.optional().describe('기준 설계(선택): 키·다리 길이·색·심은 사슬(꼬리 등)을 여기서 가져옵니다. 없으면 기본 사람(키 1.75m)');
type ImportOut = { ok: boolean; code?: string; message?: string; files?: string[]; passed?: boolean; reasons?: string[]; stats?: { triangles: number; components: number; volumeL: number }; report?: { meshTipX: number; meshArmY: number }; texture?: string; seconds?: number };
async function runImport(job: Job, glbPath: string, args: { name: string; base_design?: unknown; close?: number; keep_fingers?: boolean }) {
  const r = await runTask<ImportOut>(job, { kind: 'import', glbPath, name: args.name, base: args.base_design, close: args.close, foldFingers: !args.keep_fingers, outDir: job.dir });
  if (!r.ok) throw new PluginError(r.code ?? 'internal', r.message ?? '가져오기 실패');
  job.files.push(...r.files!);
  log(`import ${args.name}: ${r.stats!.triangles} tris, ${r.stats!.volumeL.toFixed(1)}L, check ${r.passed ? 'pass' : 'fail'}`);
  if (!r.passed) throw new PluginError('bad_input', '가져온 설계가 빠른 검사에서 반려됐습니다(report.md 참고): ' + r.reasons!.join(' '));
}

const importShape = {
  glb_path: z.string().describe('이미지 → 3D 생성 모델(TRELLIS 등)이 만든 GLB 파일 경로. 절대 경로 또는 Rigsmith 폴더 기준'),
  name: nameField,
  base_design: baseField,
  close: z.number().int().min(0).max(6).optional().describe('표면 구멍 메우기 칸 수(4mm 격자). 기본 2. 다시 뽑은 메시가 여러 덩어리면 키웁니다'),
  keep_fingers: z.boolean().optional().describe('true면 손가락 웨이트를 손으로 모으지 않습니다(손가락이 떨어져 생성된 메시만). 기본 false'),
};
server.registerTool('import_mesh', {
  title: '생성 메시 가져오기',
  description: '이미지 → 3D 생성 모델이 만든 GLB를 사람형으로 리깅합니다. 꽉 찬 한 겹으로 다시 뽑고(<이름>_source.glb), 팔 길이를 메시에 맞춘 설계(<이름>.json, style "generated")를 쓰고, 빠른 검사(report.md)를 통과하면 GLB 두 판(보조 본 있음·없음, 걷기·숨쉬기 클립)을 씁니다. 붙어 나온 네 손가락은 손으로 묶습니다. 10~30초, 돈이 들지 않습니다.',
  inputSchema: importShape,
}, (args, extra) => runJob({ tool: 'import_mesh', args, extra: extra as unknown as Extra, paid: false, schema: z.object(importShape) }, async (job) => {
  const glb = inputFile(args.glb_path, '생성 GLB');
  await job.progress(0, 1, '다시 뽑고 뼈대를 맞추는 중입니다(10~30초)');
  await runImport(job, glb, args);
  await job.progress(1, 1, '끝났습니다');
  return { files: [...job.files] };
}));

const photoShape = {
  image_path: z.string().describe('사진 경로(PNG·JPEG·WebP). 절대 경로 또는 Rigsmith 폴더 기준. 단색·밝은 배경이면 배경을 지웁니다(투명 PNG면 그대로)'),
  name: nameField,
  base_design: baseField,
  faces: z.number().int().min(10000).max(300000).optional().describe('TRELLIS가 낼 면 수. 기본 50000'),
  resolution: z.enum(['512', '1024']).optional().describe('TRELLIS 해상도. 기본 512(8GB 그래픽카드)'),
  close: z.number().int().min(0).max(6).optional().describe('표면 구멍 메우기 칸 수. 기본 2'),
  keep_server: z.boolean().optional().describe('true면 끝난 뒤 TRELLIS 서버를 끄지 않습니다(이어서 여러 장 만들 때). 기본 false'),
};
server.registerTool('photo_to_design', {
  title: '사진으로 캐릭터 만들기',
  description: '사진 한 장으로 리깅된 캐릭터를 만듭니다: 배경 지우기(<이름>_cutout.png) → 이 PC의 TRELLIS.2로 3D 메시 생성(<이름>_trellis.glb, 서버가 꺼져 있으면 켜고 끝나면 끔) → import_mesh와 같은 가져오기(원본 메시, 설계, GLB 두 판). TRELLIS 설치본(TRELLIS_ROOT)과 NVIDIA 그래픽카드가 있어야 합니다. 서버 켜기를 포함해 5~10분 걸립니다. 유료 API를 부르지 않습니다.',
  inputSchema: photoShape,
}, (args, extra) => runJob({ tool: 'photo_to_design', args, extra: extra as unknown as Extra, paid: false, schema: z.object(photoShape) }, async (job) => {
  const photo = inputFile(args.image_path, '사진');
  const total = 4;
  await job.progress(0, total, '사진 배경을 지우는 중입니다');
  const page = await getPage();
  const cut = await cutoutBackground(page, new Uint8Array(readFileSync(photo)), path.basename(photo));
  const cutFile = path.join(job.dir, `${args.name}_cutout.png`);
  writeFileSync(cutFile, cut.png);
  job.files.push(`${args.name}_cutout.png`);
  if (job.signal.aborted) throw new PluginError('cancelled', '취소했습니다.');
  await job.progress(1, total, 'TRELLIS 서버를 준비하는 중입니다(꺼져 있으면 1~3분)');
  const wrap = async <T>(f: () => Promise<T>): Promise<T> => {
    try { return await f(); } catch (e) {
      const code = (e as { code?: string }).code;
      throw new PluginError(code === 'cancelled' || code === 'missing_program' || code === 'upstream_failed' ? code : 'internal', e instanceof Error ? e.message : String(e));
    }
  };
  const srv = await wrap(() => ensureTrellis(path.join(job.dir, 'trellis-server.log'), job.signal, log));
  const genName = `${args.name}_trellis.glb`;
  try {
    await job.progress(2, total, 'TRELLIS로 3D 메시를 만드는 중입니다(1~2분)');
    await wrap(() => runTrellis(cutFile, path.join(job.dir, genName), args.faces ?? 50000, args.resolution ?? '512', job.signal));
    job.files.push(genName);
  } finally {
    if (srv.started && !args.keep_server) srv.stop();
  }
  await job.progress(3, total, '다시 뽑고 뼈대를 맞추는 중입니다');
  await runImport(job, path.join(job.dir, genName), args);
  await job.progress(4, total, '끝났습니다');
  return { files: [...job.files] };
}));

// ---------- export_sprites ----------
const spriteShape = {
  design: designField,
  cell: z.number().int().min(32).max(512).optional().describe('칸 한 변(픽셀). 기본 128'),
  directions: z.union([z.literal(4), z.literal(8)]).optional().describe('방향 수. 기본 8'),
};
server.registerTool('export_sprites', {
  title: '스프라이트 시트',
  description: '설계의 GLB와 같은 메시·걷기·숨쉬기 클립을 여러 방향에서 정사영으로 그려 <이름>_sprites.png(투명 배경)와 칸 정보 <이름>_sprites.json을 씁니다. 스타일은 설계의 style을 따릅니다. 조각 방식은 수 초, 클레이·이은 방식은 메시를 뽑느라 20~30초 걸립니다. 이 PC에 Chrome이 있어야 합니다. 돈이 들지 않습니다.',
  inputSchema: spriteShape,
}, (args, extra) => runJob({ tool: 'export_sprites', args, extra: extra as unknown as Extra, paid: false, schema: z.object(spriteShape) }, async (job) => {
  const d = parseOrThrow(args.design);
  await job.progress(0, 2, '그림 준비 중입니다');
  const page = await getPage();
  if (job.signal.aborted) throw new PluginError('cancelled', '취소했습니다.');
  await job.progress(1, 2, '메시를 만들고 칸마다 그리는 중입니다');
  const options: Record<string, unknown> = {};
  if (args.cell) options.cell = args.cell;
  if (args.directions) options.directions = args.directions;
  const r = await page.evaluate((s) => (window as unknown as { rigsmithBench: { sprites: (x: unknown) => Promise<{ png: string; meta: unknown }> } }).rigsmithBench.sprites(s), { design: d, options });
  const png = `${d.name}_sprites.png`, json = `${d.name}_sprites.json`;
  writeFileSync(path.join(job.dir, png), Buffer.from(r.png, 'base64'));
  writeFileSync(path.join(job.dir, json), JSON.stringify(r.meta, null, 2) + '\n');
  job.files.push(png, json);
  await job.progress(2, 2, '끝났습니다');
  return { files: [...job.files] };
}));

const transport = new StdioServerTransport();
await server.connect(transport);
// 허브가 표준 입력을 닫으면 브라우저를 닫고 끝납니다.
process.stdin.on('close', () => { void (browserRef?.close() ?? Promise.resolve()).finally(() => process.exit(0)); setTimeout(() => process.exit(0), 2000); });
log(`rigsmith plugin ready (hub mode: ${HUB_MODE}, outputs: ${OUTPUT_DIR})`);
