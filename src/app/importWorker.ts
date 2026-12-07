// 생성 GLB 가져오기(화면용): 메시·텍스처 읽기 → 겹친 정점 붙이기 → 꽉 찬 한 겹으로 다시 뽑기 → 지금 틀 뼈대 맞추기 → 원본 메시 GLB.
// 명령줄 npm run import-mesh와 같은 함수(core/importMesh.ts)를 씁니다. 텍스처는 브라우저가 풉니다(PNG·JPEG·WebP).
import { createHashLike } from '../core/checks/hash.ts';
import type { Colors, Params, TemplateId } from '../core/creature.ts';
import type { Facing } from '../core/fitTemplates.ts';
import { type Texture, parseGltfMesh } from '../core/generated.ts';
import { writeStaticGlb } from '../core/glb.ts';
import { importMesh } from '../core/importMesh.ts';

interface Msg { bytes: Uint8Array; fileName: string; name: string; template: TemplateId; base: Params; colors: Colors; size?: number; facing?: Facing }

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { bytes, fileName, name, template, base, colors, size, facing } = e.data;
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
    const r = importMesh(raw, tex, { template, base, colors, size, facing });
    const source = writeStaticGlb(`${name}_source`, r.mesh, r.colors, { rigsmith: { kind: 'generatedSource', from: fileName, template, ...r.meta, rawTriangles: r.rawTriangles } });
    (self as unknown as Worker).postMessage({
      ok: true, source, hash: createHashLike(source), params: r.params, report: r.report,
      stats: { inTriangles: raw.indices.length / 3, triangles: r.stats.triangles, components: r.stats.components, volumeL: r.stats.volumeL, texture: tex ? `${tex.width}×${tex.height}` : raw.colors ? '정점색' : '없음' },
      seconds: (performance.now() - t0) / 1000,
    }, [source.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
