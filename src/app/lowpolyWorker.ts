// 도형풍(이은 방식) 미리보기 메시를 웹 워커에서 만듭니다(메시 뽑기 + 면 줄이기에 10초 넘게 걸림).
// GLB 내보내기와 같은 함수를 써서, 화면에 보이는 메시·웨이트가 GLB와 같습니다.
import { exportHumanoid } from '../core/export.ts';
import type { BodyColors, HumanoidParams } from '../core/humanoid.ts';
import type { Style } from '../core/lowpoly.ts';
import type { PlantSpec } from '../core/planted.ts';

self.onmessage = (e: MessageEvent<{ id: number; params: HumanoidParams; planted: PlantSpec[]; colors: BodyColors; style: Style; helpers: boolean }>) => {
  const { id, params, planted, colors, style, helpers } = e.data;
  try {
    const t0 = performance.now();
    const r = exportHumanoid(params, planted, 'Preview', { colors, style });
    const v = r.variants.find((x) => x.helpers === helpers)!;
    const out = { positions: r.mesh.positions, normals: r.mesh.normals, indices: r.mesh.indices, colors: r.colors, joints: v.skin.joints, weights: v.skin.weights };
    (self as unknown as Worker).postMessage({ id, ok: true, ...out, rawTriangles: r.rawTriangles, seconds: (performance.now() - t0) / 1000 }, Object.values(out).map((a) => a.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String(err) });
  }
};
