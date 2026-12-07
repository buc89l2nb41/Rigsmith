// Node(명령줄·MakerHub)에서 설계 JSON의 source(원본 메시)를 파일로 읽게 합니다.
// 경로는 지금 작업 폴더 기준으로 먼저 찾고, 없으면 Rigsmith 폴더 기준으로 찾습니다(설계에는 Rigsmith 폴더 기준 상대 경로를 적음).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setSourceLoader } from '../../src/core/design.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
export function readSourceFile(file: string): Uint8Array {
  const a = resolve(process.cwd(), file);
  return new Uint8Array(readFileSync(existsSync(a) ? a : resolve(ROOT, file)));
}
setSourceLoader(readSourceFile);
