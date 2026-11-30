// 무거운 계산(검사, GLB 내보내기)을 워커 스레드에서 돌립니다. 취소하면 서버가 이 스레드를 바로 끊습니다.
import { parentPort, workerData } from 'node:worker_threads';
import { checkDesign, formatReport } from '../src/core/checks/index.ts';
import { hexToRgb, serializeDesign } from '../src/core/design.ts';
import { exportHumanoid } from '../src/core/export.ts';

type Task = { kind: 'check'; design: unknown; level: 'fast' | 'full' } | { kind: 'export'; design: unknown };
const t = workerData as Task;

try {
  if (t.kind === 'check') {
    const r = checkDesign(t.design, t.level);
    const { design: _d, exported: _e, ...rest } = r;
    parentPort!.postMessage({ ok: true, report: rest, markdown: formatReport(r) });
  } else {
    const fast = checkDesign(t.design, 'fast');
    if (!fast.ok || !fast.design) {
      parentPort!.postMessage({ ok: false, code: 'bad_input', message: '설계가 빠른 검사에서 반려됐습니다: ' + fast.reasons.join(' '), markdown: formatReport(fast) });
    } else {
      const d = fast.design;
      const r = exportHumanoid(d.body, d.plants, d.name, { colors: { skin: hexToRgb(d.palette.skin), shirt: hexToRgb(d.palette.shirt), pants: hexToRgb(d.palette.pants), shoes: hexToRgb(d.palette.shoes) }, style: d.style });
      const files = r.variants.map((v) => ({ name: v.fileName, bytes: v.glb }));
      parentPort!.postMessage({
        ok: true, files, designJson: serializeDesign(d), markdown: formatReport(fast),
        stats: { rawTriangles: r.rawTriangles, triangles: r.mesh.indices.length / 3, components: r.components, volumeL: r.volumeM3 * 1000 },
      }, files.map((f) => f.bytes.buffer as ArrayBuffer));
    }
  }
} catch (e) {
  parentPort!.postMessage({ ok: false, code: 'internal', message: e instanceof Error ? e.message : String(e) });
}
