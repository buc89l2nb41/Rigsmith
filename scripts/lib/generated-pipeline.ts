// 생성 메시 흐름의 공용 부분(명령줄 photo-to-design·import-mesh와 MakerHub 도구가 함께 씀).
//  - cutoutBackground: 브라우저 캔버스로 사진을 읽어 단색·그라데이션 배경을 지움
//  - ensureTrellis / runTrellis: 이 PC의 TRELLIS.2 서버 켜기·생성·끄기(취소 신호를 받음)
//  - importGenerated: 생성 GLB → 원본 메시(_source.glb) + 설계 JSON(style "generated")
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Page } from 'playwright-core';
import { createHashLike } from '../../src/core/checks/hash.ts';
import { type Design, colorsOf, defaultDesign, parseDesign, serializeDesign } from '../../src/core/design.ts';
import type { TemplateId } from '../../src/core/creature.ts';
import type { Facing } from '../../src/core/fitTemplates.ts';
import { SOLIDIFY_DEFAULTS, parseGltfMesh, sourceStats } from '../../src/core/generated.ts';
import { importMesh } from '../../src/core/importMesh.ts';
import { writeStaticGlb } from '../../src/core/glb.ts';
import { decodePng } from './png.ts';

export const RIGSMITH_ROOT = resolve(import.meta.dirname, '..', '..');
export const TRELLIS_ROOT = process.env.TRELLIS_ROOT ?? 'D:\\TRELLIS2-stableprojectorz';
export const TRELLIS_PY = join(TRELLIS_ROOT, 'tools', 'python', 'python.exe');
export const TRELLIS_URL = 'http://127.0.0.1:8080/';

// 브라우저 쪽 코드는 문자열로 넘깁니다(tsx가 함수에 넣는 도우미가 브라우저에 없음).
const CUT = `async (src) => {
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('그림을 읽지 못했습니다')); i.src = src; });
  const W = im.width, H = im.height;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.drawImage(im, 0, 0);
  const d = g.getImageData(0, 0, W, H); const a = d.data;
  const corners = [0, W - 1, (H - 1) * W, H * W - 1];
  if (corners.some((p) => a[p * 4 + 3] < 250)) return { png: c.toDataURL('image/png').split(',')[1], kept: -1, already: true };
  const bg = new Uint8Array(W * H); const q = new Int32Array(W * H); let qh = 0, qt = 0;
  const push = (p) => { if (!bg[p]) { bg[p] = 1; q[qt++] = p; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  const sat = (p) => Math.max(a[p], a[p + 1], a[p + 2]) - Math.min(a[p], a[p + 1], a[p + 2]);
  while (qh < qt) {
    const p = q[qh++]; const x = p % W, y = (p / W) | 0; const o = p * 4;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
      const n = Y * W + X; if (bg[n]) continue; const no = n * 4;
      const diff = Math.abs(a[no] - a[o]) + Math.abs(a[no + 1] - a[o + 1]) + Math.abs(a[no + 2] - a[o + 2]);
      if (diff < 18 && sat(no) < 22 && (a[no] + a[no + 1] + a[no + 2]) / 3 > 150) { bg[n] = 1; q[qt++] = n; }
    }
  }
  const lab = new Int32Array(W * H); let best = 0, bestN = 0, id = 0;
  for (let p = 0; p < W * H; p++) if (!bg[p] && !lab[p]) {
    id++; let n = 0; qh = 0; qt = 0; q[qt++] = p; lab[p] = id;
    while (qh < qt) { const r = q[qh++]; n++; const x = r % W, y = (r / W) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; const m = Y * W + X; if (!bg[m] && !lab[m]) { lab[m] = id; q[qt++] = m; } } }
    if (n > bestN) { bestN = n; best = id; }
  }
  const outside = new Uint8Array(W * H); qh = 0; qt = 0;
  const pushO = (p) => { if (!outside[p] && lab[p] !== best) { outside[p] = 1; q[qt++] = p; } };
  for (let x = 0; x < W; x++) { pushO(x); pushO((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { pushO(y * W); pushO(y * W + W - 1); }
  while (qh < qt) { const r = q[qh++]; const x = r % W, y = (r / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; pushO(Y * W + X); } }
  for (let p = 0; p < W * H; p++) a[p * 4 + 3] = outside[p] ? 0 : 255;
  g.putImageData(d, 0, 0);
  return { png: c.toDataURL('image/png').split(',')[1], kept: bestN, already: false };
}`;

/** 사진 배경을 지운 PNG. 이미 투명한 그림이면 그대로 PNG로 바꿔 돌려줍니다. */
export async function cutoutBackground(page: Page, photo: Uint8Array, fileName: string): Promise<{ png: Uint8Array; kept: number; already: boolean }> {
  const ext = fileName.toLowerCase().split('.').pop();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
  const r = await page.evaluate(([code, src]) => (0, eval)(code)(src), [CUT, `data:${mime};base64,${Buffer.from(photo).toString('base64')}`] as const) as { png: string; kept: number; already: boolean };
  return { png: new Uint8Array(Buffer.from(r.png, 'base64')), kept: r.kept, already: r.already };
}

const trellisUp = async () => { try { return (await fetch(TRELLIS_URL)).ok; } catch { return false; } };

/** TRELLIS 서버가 꺼져 있으면 켭니다. stop()은 우리가 켰을 때만 끕니다. */
export async function ensureTrellis(logFile: string, signal?: AbortSignal, log: (m: string) => void = () => {}): Promise<{ started: boolean; stop: () => void }> {
  if (!existsSync(TRELLIS_PY)) throw Object.assign(new Error(`TRELLIS 설치본을 찾지 못했습니다: ${TRELLIS_PY} (TRELLIS_ROOT로 설치 폴더를 알려 주세요)`), { code: 'missing_program' });
  // 끄기: 우리가 켠 실행 줄(cmd → python)을 통째로 끄고, 혹시 남은 8080 서버(설치 폴더의 python)도 끕니다.
  // 서버가 아직 포트를 열기 전에 취소해도 남지 않게, 포트가 아니라 켠 프로세스 번호로 끕니다.
  const stop = (pid: number | undefined) => () => {
    if (pid === undefined) return;
    spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    const root = TRELLIS_ROOT.replace(/'/g, "''");
    spawnSync('powershell.exe', ['-NoProfile', '-Command', `$c = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue; if ($c) { $p = Get-Process -Id $c.OwningProcess; if ($p.Path -like '${root}\\*') { Stop-Process -Id $p.Id -Force } }`], { windowsHide: true, stdio: 'ignore' });
  };
  if (await trellisUp()) return { started: false, stop: stop(undefined) };
  log('TRELLIS 서버를 켭니다(모델을 읽느라 1~3분 걸립니다).');
  // 출력을 파일로 받아야 서버가 멈추지 않습니다(출력이 닫힌 채로 켜면 모델을 읽다 멈춤).
  const fd = openSync(logFile, 'w');
  const child = spawn('cmd.exe', ['/c', join(RIGSMITH_ROOT, 'scripts', 'trellis', 'start.bat')], { env: { ...process.env, TRELLIS_ROOT }, detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
  child.unref();
  const s = stop(child.pid);
  const until = Date.now() + 15 * 60 * 1000;
  while (!(await trellisUp())) {
    if (signal?.aborted) { s(); throw Object.assign(new Error('취소했습니다.'), { code: 'cancelled' }); }
    if (Date.now() > until) { s(); throw Object.assign(new Error('TRELLIS 서버가 15분 안에 켜지지 않았습니다.'), { code: 'upstream_failed' }); }
    if (/Traceback|CUDA out of memory/.test(readFileSync(logFile, 'utf-8'))) { s(); throw Object.assign(new Error(`TRELLIS 서버가 켜지다 멈췄습니다. 기록: ${logFile}`), { code: 'upstream_failed' }); }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { started: true, stop: s };
}

/** 배경을 지운 PNG → TRELLIS GLB. 취소하면 생성 프로세스를 끊습니다. */
export function runTrellis(png: string, outGlb: string, faces: number, resolution: string, signal?: AbortSignal): Promise<{ seconds: string }> {
  return new Promise((res, rej) => {
    const p = spawn(TRELLIS_PY, ['-I', join(RIGSMITH_ROOT, 'scripts', 'trellis', 'run.py'), png, outGlb, String(faces), resolution], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const onAbort = () => { p.kill(); rej(Object.assign(new Error('취소했습니다.'), { code: 'cancelled' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.on('exit', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code !== 0 || !existsSync(outGlb)) return rej(Object.assign(new Error('TRELLIS 생성 실패: ' + (err || out).split('\n').slice(-6).join(' ')), { code: 'upstream_failed' }));
      res({ seconds: (out.trim().split('\n').pop() ?? '').replace(/^generate/, '생성') });
    });
  });
}

export interface ImportOptions {
  name: string; base?: Design; height?: number; cell?: number; close?: number; foldFingers?: boolean; outDir: string;
  /** 틀(base가 있으면 base의 틀). 기본 사람형 */
  template?: TemplateId;
  /** 비사람형: 가장 긴 쪽(m). 없으면 틀 몸 크기 */
  size?: number;
  /** 비사람형: 앞 방향 */
  facing?: Facing;
}
export interface ImportResult {
  design: Design; designFile: string; sourceFile: string; stats: ReturnType<typeof sourceStats>; rawTriangles: number; inTriangles: number; texture: string;
  /** 사람형 맞춤 값(비사람형은 없음) */
  report?: { meshTipX: number; meshArmY: number; proxyTipX: number; proxyArmY: number };
  /** 사람이 읽는 맞춤 결과(모든 틀) */
  fitLines: string[];
  seconds: number;
}

/** 원본 메시 파일 경로를 설계에 적을 모양으로: Rigsmith 폴더 안이면 상대 경로(/), 밖이면 절대 경로 */
export function sourcePathForDesign(file: string): string {
  const rel = relative(RIGSMITH_ROOT, file);
  return !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : resolve(file).split(sep).join('/');
}

/** 생성 GLB → 원본 메시 + 설계 JSON. 다시 뽑은 메시가 한 덩어리가 아니면 오류를 던집니다. */
export function importGenerated(glb: Uint8Array, glbName: string, o: ImportOptions): ImportResult {
  const t0 = performance.now();
  const template = o.base?.template ?? o.template ?? 'humanoid';
  const base = o.base ?? defaultDesign(o.name, template);
  const raw = parseGltfMesh(glb);
  const tex = raw.image && raw.image.mime === 'image/png' ? decodePng(raw.image.bytes) : null;
  const r = importMesh(raw, tex, { template, base: base.body, colors: colorsOf(base), close: o.close, height: o.height, size: o.size, facing: o.facing, cell: o.cell });
  const stats = r.stats;
  const close = o.close ?? SOLIDIFY_DEFAULTS.close;
  if (stats.components !== 1) throw Object.assign(new Error(`다시 뽑은 메시가 ${stats.components}덩어리입니다(부피 ${stats.volumeL.toFixed(1)}L). 생성 메시 표면에 큰 구멍이 있을 수 있습니다. close 값을 키워 보세요(지금 ${close}칸).`), { code: 'bad_input' });
  mkdirSync(o.outDir, { recursive: true });
  const sourceFile = join(o.outDir, `${o.name}_source.glb`);
  const srcBytes = writeStaticGlb(`${o.name}_source`, r.mesh, r.colors, { rigsmith: { kind: 'generatedSource', from: basename(glbName), template, ...r.meta, rawTriangles: r.rawTriangles } });
  writeFileSync(sourceFile, srcBytes);
  const d = defaultDesign(o.name, template);
  d.style = 'generated';
  d.body = r.params as typeof d.body;
  d.palette = { ...base.palette };
  d.plants = base.plants.map((p) => ({ ...p }));
  d.source = { file: sourcePathForDesign(sourceFile), hash: createHashLike(srcBytes), foldFingers: template === 'humanoid' && o.foldFingers !== false };
  d.notes = `생성 메시 ${basename(glbName)}에서 가져옴. 격자 ${(r.meta.cellM * 1000).toFixed(1)}mm로 다시 뽑음. 틀 뼈대를 메시에 맞춤: ${r.report.join(' / ')}.`;
  const check = parseDesign(JSON.parse(serializeDesign(d)));
  if (!check.design) throw Object.assign(new Error('만든 설계가 형식 검사를 통과하지 못했습니다: ' + check.errors.join(' ')), { code: 'internal' });
  const designFile = join(o.outDir, `${o.name}.json`);
  writeFileSync(designFile, serializeDesign(d));
  return { design: check.design, designFile, sourceFile, stats, rawTriangles: r.rawTriangles, inTriangles: raw.indices.length / 3, texture: tex ? `${tex.width}×${tex.height}` : raw.colors ? '정점색' : '없음', report: r.humanoid, fitLines: r.report, seconds: (performance.now() - t0) / 1000 };
}
