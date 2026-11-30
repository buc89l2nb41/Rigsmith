// 브라우저와 Node 모두에서 쓰는 작은 해시(FNV-1a 64비트를 32비트 두 개로). 결정성 비교용이고 보안용이 아닙니다.
export function createHashLike(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ bytes[(bytes.length - 1 - i)], 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
