import { defineConfig } from 'vite';

export default defineConfig({
  // 결과물 폴더는 지켜보지 않습니다(명령줄이 파일을 쓰는 동안 화면이 다시 읽히지 않게).
  server: { port: 5183, strictPort: true, watch: { ignored: ['**/bench-out/**', '**/out/**', '**/library/**', '**/.gen/**', '**/docs/verify/**'] } },
});
