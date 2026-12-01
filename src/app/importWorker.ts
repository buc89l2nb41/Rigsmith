// 생성 GLB 가져오기(화면용): 메시·텍스처 읽기 → 겹친 정점 붙이기 → 꽉 찬 한 겹으로 다시 뽑기 → 뼈대 맞추기 → 원본 메시 GLB.
// 명령줄 npm run import-mesh와 같은 함수를 씁니다. 텍스처는 브라우저가 풉니다(PNG·JPEG·WebP).
import { createHashLike } from '../core/checks/hash.ts';
import type { Colors } from '../core/creature.ts';
import { SOLIDIFY_DEFAULTS, type Texture, fitHumanoid, parseGltfMesh, solidify, sourceStats, weldWithColors } from '../core/generated.ts';
import { writeStaticGlb } from '../core/glb.ts';
import { type HumanoidParams, humanoidHeight } from '../core/humanoid.ts';

self.onmessage = async (e: MessageEvent<{ bytes: Uint8Array; fileName: string; name: string; base: HumanoidParams; colors: Colors }>) => {
  const { bytes, fileName, name, base, colors } = e.data;
  try {
    const t0 = performance.now();
    const raw = parseGltfMesh(bytes);
    let tex: Texture | null = null;
    if (raw.image) {
      const bmp = await createImageBitmap(new Blob([raw.image.bytes as BlobPart], { type: raw.image.mime }));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      tex = { width: bmp.width, height: bmp.height, rgba: g.getImageData(0, 0, bmp.width, bmp.height).data };
    }
    const welded = weldWithColors(raw, tex);
    const height = humanoidHeight(base);
    const solid = solidify(welded, { ...SOLIDIFY_DEFAULTS, height });
    const st = sourceStats(solid.mesh);
    const fit = fitHumanoid(solid.mesh, base, colors);
    const source = writeStaticGlb(`${name}_source`, solid.mesh, solid.colors, { rigsmith: { kind: 'generatedSource', from: fileName, heightM: height, cellM: SOLIDIFY_DEFAULTS.cell, rawTriangles: solid.rawTriangles } });
    (self as unknown as Worker).postMessage({
      ok: true, source, hash: createHashLike(source), params: fit.params, report: fit.report,
      stats: { inTriangles: raw.indices.length / 3, triangles: st.triangles, components: st.components, volumeL: st.volumeL, texture: tex ? `${tex.width}×${tex.height}` : '없음' },
      seconds: (performance.now() - t0) / 1000,
    }, [source.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
