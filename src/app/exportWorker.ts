// 화면이 멈추지 않도록 내보내기를 웹 워커에서 돌립니다.
import type { Colors, PartEdit, Params, TemplateId } from '../core/creature.ts';
import { exportCreature } from '../core/export.ts';
import type { Style } from '../core/lowpoly.ts';
import type { PlantSpec } from '../core/planted.ts';
import { readStaticGlb } from '../core/glb.ts';
import { computeNormals } from '../core/mesh.ts';

/** 원본 메시 바이트(style generated) → 내보내기 입력 */
function sourceFrom(bytes: Uint8Array | undefined, foldFingers = true) {
  if (!bytes) return undefined;
  const s = readStaticGlb(bytes);
  return { mesh: { positions: s.positions, indices: s.indices, normals: computeNormals(s.positions, s.indices) }, colors: s.colors, foldFingers };
}


self.onmessage = (e: MessageEvent<{ template: TemplateId; params: Params; planted: PlantSpec[]; parts?: PartEdit[]; sourceBytes?: Uint8Array; foldFingers?: boolean; name: string; colors: Colors; style?: Style }>) => {
  try {
    const t0 = performance.now();
    const d = e.data;
    const r = exportCreature({ template: d.template, params: d.params, plants: d.planted, colors: d.colors, style: d.style, parts: d.parts, source: sourceFrom(d.sourceBytes, d.foldFingers) }, d.name);
    const files = r.variants.map((v) => ({ name: v.fileName, bytes: v.glb, bones: v.bones }));
    (self as unknown as Worker).postMessage({
      ok: true,
      files,
      triangles: r.mesh.indices.length / 3,
      rawTriangles: r.rawTriangles,
      components: r.components,
      volumeL: r.volumeM3 * 1000,
      massKg: r.massKg,
      seconds: (performance.now() - t0) / 1000,
    }, files.map((f) => f.bytes.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
