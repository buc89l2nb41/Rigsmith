// 미리보기·스프라이트용 GLB 메시(웨이트·정점색 포함)를 웹 워커에서 만듭니다(메시 뽑기 + 면 줄이기에 10초 넘게 걸림).
// GLB 내보내기와 같은 함수를 써서, 화면에 보이는 메시·웨이트가 GLB와 같습니다. 모든 틀·스타일이 됩니다.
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


self.onmessage = (e: MessageEvent<{ id: number; template: TemplateId; params: Params; planted: PlantSpec[]; parts?: PartEdit[]; sourceBytes?: Uint8Array; foldFingers?: boolean; colors: Colors; style: Style; helpers: boolean }>) => {
  const { id, template, params, planted, parts, colors, style, helpers, sourceBytes, foldFingers } = e.data;
  try {
    const t0 = performance.now();
    const r = exportCreature({ template, params, plants: planted, colors, style, parts, source: sourceFrom(sourceBytes, foldFingers) }, 'Preview');
    const v = r.variants.find((x) => x.helpers === helpers) ?? r.variants[0];
    const out = { positions: r.mesh.positions, normals: r.mesh.normals, indices: r.mesh.indices, colors: r.colors, joints: v.skin.joints, weights: v.skin.weights };
    (self as unknown as Worker).postMessage({ id, ok: true, ...out, rawTriangles: r.rawTriangles, seconds: (performance.now() - t0) / 1000 }, Object.values(out).map((a) => a.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String(err) });
  }
};
