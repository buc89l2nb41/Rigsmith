// Rigsmith MCP 서버(stdio). Claude Code가 에이전트가 되어 설계 JSON 초안을 쓰고, 검사기가 판정합니다.
// 도구: 형식 설명, 검사, 그림, 라이브러리 저장(전체 검사 통과 시 GLB 두 판·스프라이트 시트와 함께), 기록 요약, 사람 개입 기록
// 기록: library/agent-log.jsonl (초안 수, 통과·반려, 반려 이유, 사람이 끼어든 횟수)
//
// Claude Code 설정(.mcp.json): { "mcpServers": { "rigsmith": { "command": "node", "args": ["--import", "tsx", "scripts/mcp/server.ts"] } } }
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { checkDesign, formatReport } from '../../src/core/checks/index.ts';
import { defaultDesign, designFraming, designInput, designSchemaText, parseDesign, serializeDesign } from '../../src/core/design.ts';
import { exportCreature } from '../../src/core/export.ts';
import { generationGuide } from '../../src/core/genPrompt.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const LIB = join(ROOT, 'library');
const LOG = join(LIB, 'agent-log.jsonl');
mkdirSync(LIB, { recursive: true });

function log(entry: Record<string, unknown>) {
  appendFileSync(LOG, JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');
}

const designArg = z.union([z.string(), z.record(z.string(), z.unknown())]).describe('설계 JSON(객체 또는 문자열). 형식은 rigsmith_schema 참고');

// ---- 그림: Vite 개발 서버 + headless Chrome(GPU). 처음 부를 때 띄웁니다. ----
let renderCtx: Promise<{ page: import('playwright-core').Page }> | null = null;
function getRenderer() {
  if (!renderCtx) {
    renderCtx = (async () => {
      const { createServer } = await import('vite');
      const { chromium } = await import('playwright-core');
      const server = await createServer({ root: ROOT, server: { port: 5187, strictPort: false }, logLevel: 'silent' });
      await server.listen();
      const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5187/';
      const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
      const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1 });
      await page.goto(url + '?render');
      await page.waitForFunction(() => 'rigsmithBench' in window, null, { timeout: 30000 });
      return { page };
    })();
  }
  return renderCtx;
}

const VIEWS: Record<string, { yaw: number; pitch: number }> = {
  front: { yaw: 0, pitch: 0.08 }, 'three-quarter': { yaw: 0.6, pitch: 0.12 }, side: { yaw: Math.PI / 2, pitch: 0.08 }, back: { yaw: Math.PI, pitch: 0.1 },
};

const server = new McpServer({ name: 'rigsmith', version: '0.1.0' });

server.registerTool('rigsmith_schema', {
  description: 'Rigsmith 설계 JSON 형식, 매개변수 범위, 본 이름, 기본 예시를 돌려줍니다. 설계를 쓰기 전에 먼저 부르세요.',
  inputSchema: {},
}, async () => ({
  content: [{ type: 'text', text: designSchemaText() + '\n\n기본 예시:\n```json\n' + serializeDesign(defaultDesign('Example')) + '```' }],
}));

server.registerTool('rigsmith_check', {
  description: '설계 JSON을 검사합니다. level "fast"(수 초)는 형식·사람형 규칙·뼈 축 끊김·손가락 분리·웨이트, "full"(1분 안팎)은 GLB 내보내기 검사와 결정성까지 봅니다. 반려되면 이유를 보고 고쳐 다시 부르세요.',
  inputSchema: { design: designArg, level: z.enum(['fast', 'full']).optional() },
}, async ({ design, level }) => {
  const r = checkDesign(design, level ?? 'fast');
  log({ tool: 'check', name: r.name, level: r.level, ok: r.ok, reasons: r.reasons, seconds: r.seconds });
  return { content: [{ type: 'text', text: formatReport(r) + (r.ok ? '' : '\n\n반려 이유\n' + r.reasons.map((x) => `- ${x}`).join('\n')) }] };
});

server.registerTool('rigsmith_render', {
  description: '설계를 그려 PNG로 돌려줍니다. 스타일은 설계의 style을 따릅니다(로우폴리는 GLB와 같은 메시, 한 덩어리 방식은 15초 안팎). view: front, three-quarter, side, back. mode "weight"와 bone을 주면 그 본의 웨이트를 색으로 보여 줍니다.',
  inputSchema: { design: designArg, view: z.enum(['front', 'three-quarter', 'side', 'back']).optional(), mode: z.enum(['surface', 'weight']).optional(), bone: z.string().optional() },
}, async ({ design, view, mode, bone }) => {
  const p = parseDesign(design);
  if (!p.design) return { content: [{ type: 'text', text: '설계 형식이 틀려 그릴 수 없습니다:\n' + p.errors.map((x) => `- ${x}`).join('\n') }], isError: true };
  const d = p.design;
  const { page } = await getRenderer();
  const v = VIEWS[view ?? 'three-quarter'];
  const f = designFraming(d);
  const h = f.height;
  await page.evaluate((s) => (window as any).rigsmithBench.shot(s), {
    design: d, mode: mode ?? 'surface', bone, skeleton: false,
    yaw: v.yaw, pitch: v.pitch, distance: f.distance, target: f.target,
  });
  const png = await page.locator('#view').screenshot();
  log({ tool: 'render', name: d.name, view: view ?? 'three-quarter', mode: mode ?? 'surface' });
  return { content: [{ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' }, { type: 'text', text: `${d.name} · ${d.template} · 높이 ${(h * 100).toFixed(1)}cm · ${view ?? 'three-quarter'}` }] };
});

server.registerTool('rigsmith_save', {
  description: '설계를 전체 검사하고(30~70초, 몸이 크거나 사슬이 많을수록 김), 통과하면 library/<이름>/에 설계 JSON, GLB(사람형은 보조 본 있음·없음 두 판), 스프라이트 시트(PNG + JSON, 8방향 × 틀의 클립), 검사 보고서를 저장합니다. 반려되면 저장하지 않습니다.',
  inputSchema: { design: designArg },
}, async ({ design }) => {
  const r = checkDesign(design, 'full', { repeat: false });
  log({ tool: 'save', name: r.name, ok: r.ok, reasons: r.reasons, seconds: r.seconds });
  if (!r.ok || !r.design) return { content: [{ type: 'text', text: '저장하지 않았습니다(반려).\n\n' + formatReport(r) }], isError: true };
  const d = r.design;
  const dir = join(LIB, d.name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${d.name}.json`), serializeDesign(d));
  writeFileSync(join(dir, 'report.md'), formatReport(r) + '\n');
  const ex = r.exported ?? exportCreature(designInput(d), d.name);
  for (const v of ex.variants) writeFileSync(join(dir, v.fileName), v.glb);
  // 스프라이트 시트: GLB와 같은 메시·클립을 8방향 정사영으로(그림 도구와 같은 headless Chrome)
  const { page } = await getRenderer();
  const sp = await page.evaluate((s) => (window as any).rigsmithBench.sprites(s), { design: d });
  writeFileSync(join(dir, `${d.name}_sprites.png`), Buffer.from(sp.png, 'base64'));
  writeFileSync(join(dir, `${d.name}_sprites.json`), JSON.stringify(sp.meta, null, 2) + '\n');
  return { content: [{ type: 'text', text: `저장함: library/${d.name}/ (${d.name}.json, ${ex.variants.map((v) => v.fileName).join(', ')}, ${d.name}_sprites.png·json, report.md)\n\n` + formatReport(r) }] };
});

server.registerTool('rigsmith_generation_guide', {
  description: '설계를 바탕으로 이미지 생성(사진 만들기)과 3D 생성(이미지 → 메시, 예: TRELLIS나 유료 3D 생성 서비스)에 넣을 영어 요청 문장, 피할 것, 주의사항, 권장 설정을 돌려줍니다. 기준 그림(클레이 정면·옆면)도 함께 돌려줍니다. 생성 AI는 부르지 않습니다.',
  inputSchema: { design: designArg },
}, async ({ design }) => {
  const p = parseDesign(design);
  if (!p.design) return { content: [{ type: 'text', text: '설계 형식이 틀렸습니다:\n' + p.errors.map((x) => `- ${x}`).join('\n') }], isError: true };
  const d = { ...p.design, style: 'clay' as const };
  const g = generationGuide(d);
  const { page } = await getRenderer();
  const f = designFraming(d);
  const images: { type: 'image'; data: string; mimeType: string }[] = [];
  for (const yaw of [0, -Math.PI / 2]) {
    await page.evaluate((s) => (window as any).rigsmithBench.shot(s), { design: d, skeleton: false, motion: 'still', yaw, pitch: 0.03, distance: f.distance, target: f.target });
    images.push({ type: 'image', data: Buffer.from(await page.locator('#view').screenshot()).toString('base64'), mimeType: 'image/png' });
  }
  log({ tool: 'guide', name: d.name });
  return { content: [{ type: 'text', text: g.markdown }, ...images] };
});

server.registerTool('rigsmith_note_human', {
  description: '사람이 설계에 끼어들었을 때(직접 고쳐 줌, 방향을 바꿈 등) 기록합니다. 과정 기록의 "사람이 끼어든 횟수"가 됩니다.',
  inputSchema: { name: z.string(), what: z.string().describe('무엇을 바꿨는지 한 줄') },
}, async ({ name, what }) => {
  log({ tool: 'human', name, what });
  return { content: [{ type: 'text', text: '기록했습니다.' }] };
});

server.registerTool('rigsmith_log', {
  description: '지금까지의 과정 기록 요약: 검사 횟수(초안), 통과·반려, 자주 나온 반려 이유, 저장한 캐릭터, 사람이 끼어든 횟수',
  inputSchema: {},
}, async () => {
  const rows = existsSync(LOG) ? readFileSync(LOG, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const checks = rows.filter((r) => r.tool === 'check');
  const saves = rows.filter((r) => r.tool === 'save');
  const reasons = new Map<string, number>();
  for (const r of [...checks, ...saves]) for (const x of (r.reasons ?? []) as string[]) { const k = x.replace(/\] .*/, ']'); reasons.set(k, (reasons.get(k) ?? 0) + 1); }
  const text = [
    `검사(초안) ${checks.length}회: 통과 ${checks.filter((r) => r.ok).length}, 반려 ${checks.filter((r) => !r.ok).length}`,
    `저장 시도 ${saves.length}회: 저장 ${saves.filter((r) => r.ok).length} (${[...new Set(saves.filter((r) => r.ok).map((r) => r.name))].join(', ') || '없음'})`,
    `반려 이유(검사 항목별): ${[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || '없음'}`,
    `사람이 끼어든 횟수: ${rows.filter((r) => r.tool === 'human').length}`,
    '',
    '캐릭터별(이름 기준): 검사 횟수 · 첫 검사 결과 · 반려 수 · 저장',
    ...[...new Set(rows.filter((r) => r.name).map((r) => r.name as string))].map((n) => {
      const c = checks.filter((r) => r.name === n);
      const sv = saves.filter((r) => r.name === n);
      return `- ${n}: 검사 ${c.length}회 · 첫 검사 ${c[0] ? (c[0].ok ? '통과' : '반려') : '없음'} · 반려 ${c.filter((r) => !r.ok).length} · 저장 ${sv.some((r) => r.ok) ? '함' : '안 함'}`;
    }),
  ].join('\n');
  return { content: [{ type: 'text', text }] };
});

await server.connect(new StdioServerTransport());
