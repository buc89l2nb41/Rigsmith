import { defineConfig, type Plugin } from 'vite';

/**
 * 개발 서버 전용 API: POST /api/prompt-design { prompt, images?: [{ mime, base64 }] } → 줄마다 JSON(진행 이벤트)을 흘려 보냅니다.
 * 이 PC에 로그인된 Claude Code로 설계를 쓰고 검사기로 판정합니다(scripts/lib/prompt-design.ts). 빌드한 화면(dist)에는 없습니다.
 */
function promptDesignApi(): Plugin {
  let busy = false;
  return {
    name: 'rigsmith-prompt-design',
    configureServer(server) {
      server.middlewares.use('/api/prompt-design', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 30_000_000) req.destroy(); });
        req.on('end', async () => {
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          const send = (o: unknown) => res.write(JSON.stringify(o) + '\n');
          let prompt = '';
          type Img = { mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; base64: string };
          let images: Img[] = [];
          // 다시 보고 고치기: mode "refine" + 지금 설계(design) + 그 설계를 그린 그림(renders, 8장까지: 네 방향 + 동작마다 한 장) + 사용자가 적은 고칠 점(request, 있으면)
          let refine: { design: string; renders: { label: string; image: Img }[]; request: string } | null = null;
          try {
            const j = JSON.parse(body);
            prompt = String(j.prompt ?? '').trim();
            images = Array.isArray(j.images) ? j.images : [];
            if (j.mode === 'refine') refine = { design: String(j.design ?? ''), renders: Array.isArray(j.renders) ? j.renders : [], request: String(j.request ?? '').trim() };
          } catch { /* 아래에서 알림 */ }
          const okTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
          const badImg = (im: Img) => !okTypes.includes(im?.mime) || typeof im.base64 !== 'string' || im.base64.length > 8_000_000;
          if (images.length > 3 || images.some(badImg)) { send({ type: 'error', message: '참고 그림은 PNG·JPEG·WebP·GIF로 3장까지, 장마다 6MB 이하입니다.' }); res.end(); return; }
          if (refine && (!refine.design || refine.design.length > 60_000 || refine.renders.length < 1 || refine.renders.length > 8 || refine.renders.some((r) => typeof r?.label !== 'string' || badImg(r.image)))) { send({ type: 'error', message: '고치기 요청에는 지금 설계와 그 설계를 그린 그림 1~8장이 있어야 합니다.' }); res.end(); return; }
          if (refine && refine.request.length > 1000) { send({ type: 'error', message: '고칠 점은 1000자 이하로 적어 주세요.' }); res.end(); return; }
          if ((!prompt && !images.length && !refine?.request) || prompt.length > 2000) { send({ type: 'error', message: '설명(2000자 이하)이나 참고 그림을 넣어 주세요.' }); res.end(); return; }
          if (busy) { send({ type: 'error', message: '앞의 요청을 만드는 중입니다. 끝난 뒤 다시 눌러 주세요.' }); res.end(); return; }
          busy = true;
          const ac = new AbortController();
          res.on('close', () => { if (!res.writableEnded) ac.abort(); });
          try {
            const { designFromPrompt, refineDesign } = await import('./scripts/lib/prompt-design.ts');
            if (refine) await refineDesign(prompt, refine.design, refine.renders.map((r) => ({ label: r.label.slice(0, 80), image: r.image })), { signal: ac.signal, onEvent: send, images, ...(refine.request ? { request: refine.request } : {}) });
            else await designFromPrompt(prompt, { signal: ac.signal, onEvent: send, images });
          } catch (e) {
            send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
          } finally {
            busy = false;
            res.end();
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [promptDesignApi()],
  // 결과물 폴더는 지켜보지 않습니다(명령줄이 파일을 쓰는 동안 화면이 다시 읽히지 않게).
  server: { port: 5183, strictPort: true, watch: { ignored: ['**/bench-out/**', '**/out/**', '**/library/**', '**/.gen/**', '**/docs/verify/**'] } },
});
