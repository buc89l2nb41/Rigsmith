// 화면이 멈추지 않도록 내보내기를 웹 워커에서 돌립니다.
import { exportHumanoid } from '../core/export.ts';
import type { BodyColors, HumanoidParams } from '../core/humanoid.ts';
import type { PlantSpec } from '../core/planted.ts';
import type { Style } from '../core/lowpoly.ts';

self.onmessage = (e: MessageEvent<{ params: HumanoidParams; planted: PlantSpec[]; name: string; colors?: BodyColors; style?: Style }>) => {
  try {
    const t0 = performance.now();
    const r = exportHumanoid(e.data.params, e.data.planted, e.data.name, { colors: e.data.colors, style: e.data.style });
    const files = r.variants.map((v) => ({ name: v.fileName, bytes: v.glb, bones: v.bones }));
    (self as unknown as Worker).postMessage({
      ok: true,
      files,
      triangles: r.mesh.indices.length / 3,
      rawTriangles: r.rawTriangles,
      components: r.components,
      volumeL: r.volumeM3 * 1000,
      seconds: (performance.now() - t0) / 1000,
    }, files.map((f) => f.bytes.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
