// 무거운 계산(검사, GLB 내보내기, 생성 메시 가져오기)을 워커 스레드에서 돌립니다. 취소하면 서버가 이 스레드를 바로 끊습니다.
import '../scripts/lib/node-source.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { importGenerated } from '../scripts/lib/generated-pipeline.ts';
import { readFileSync } from 'node:fs';
import { checkDesign, formatReport } from '../src/core/checks/index.ts';
import { designInput, parseDesign, serializeDesign } from '../src/core/design.ts';
import { exportCreature } from '../src/core/export.ts';

type Task = { kind: 'check'; design: unknown; level: 'fast' | 'full' } | { kind: 'export'; design: unknown }
  | { kind: 'import'; glbPath: string; name: string; base?: unknown; close?: number; foldFingers?: boolean; outDir: string };
const t = workerData as Task;

try {
  if (t.kind === 'import') {
    // 생성 GLB → 원본 메시 + 설계 JSON → 빠른 검사 → GLB 두 판
    const base = t.base !== undefined ? parseDesign(t.base) : null;
    if (base && !base.design) throw Object.assign(new Error('base_design 형식이 틀렸습니다: ' + base.errors.join(' ')), { code: 'bad_input' });
    const r = importGenerated(new Uint8Array(readFileSync(t.glbPath)), t.glbPath, { name: t.name, base: base?.design ?? undefined, close: t.close, foldFingers: t.foldFingers, outDir: t.outDir });
    const fast = checkDesign(JSON.parse(serializeDesign(r.design)), 'fast');
    writeFileSync(join(t.outDir, 'report.md'), formatReport(fast) + '\n');
    const files = [`${t.name}_source.glb`, `${t.name}.json`, 'report.md'];
    if (fast.ok) {
      const ex = exportCreature(designInput(r.design), r.design.name);
      for (const v of ex.variants) { writeFileSync(join(t.outDir, v.fileName), v.glb); files.push(v.fileName); }
    }
    parentPort!.postMessage({ ok: true, files, passed: fast.ok, reasons: fast.reasons, stats: r.stats, report: r.report, texture: r.texture, seconds: r.seconds });
  } else if (t.kind === 'check') {
    const r = checkDesign(t.design, t.level);
    const { design: _d, exported: _e, ...rest } = r;
    parentPort!.postMessage({ ok: true, report: rest, markdown: formatReport(r) });
  } else {
    const fast = checkDesign(t.design, 'fast');
    if (!fast.ok || !fast.design) {
      parentPort!.postMessage({ ok: false, code: 'bad_input', message: '설계가 빠른 검사에서 반려됐습니다: ' + fast.reasons.join(' '), markdown: formatReport(fast) });
    } else {
      const d = fast.design;
      const r = exportCreature(designInput(d), d.name);
      const files = r.variants.map((v) => ({ name: v.fileName, bytes: v.glb }));
      parentPort!.postMessage({
        ok: true, files, designJson: serializeDesign(d), markdown: formatReport(fast),
        stats: { rawTriangles: r.rawTriangles, triangles: r.mesh.indices.length / 3, components: r.components, volumeL: r.volumeM3 * 1000 },
      }, files.map((f) => f.bytes.buffer as ArrayBuffer));
    }
  }
} catch (e) {
  parentPort!.postMessage({ ok: false, code: (e as { code?: string }).code ?? 'internal', message: e instanceof Error ? e.message : String(e) });
}
