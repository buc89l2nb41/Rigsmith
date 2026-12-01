// 작은 PNG 읽기(Node zlib만 씀). 8비트 RGB·RGBA·회색, 겹침(interlace) 없는 그림만 읽습니다. 생성 메시의 색 텍스처용입니다.
import { inflateSync } from 'node:zlib';
import type { Texture } from '../../src/core/generated.ts';

export function decodePng(bytes: Uint8Array): Texture {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error('PNG가 아닙니다.');
  let o = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  while (o < bytes.length) {
    const len = dv.getUint32(o), type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
    const data = bytes.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { width = dv.getUint32(o + 8); height = dv.getUint32(o + 12); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`이 PNG 형식(비트 ${depth}, 겹침 ${interlace})은 읽지 못합니다.`);
  const ch = ctype === 6 ? 4 : ctype === 2 ? 3 : ctype === 4 ? 2 : ctype === 0 ? 1 : 0;
  if (!ch) throw new Error(`이 PNG 색 형식(${ctype})은 읽지 못합니다.`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[p++];
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = raw[p++];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const q = (y * width + x) * 4, s = x * ch;
      if (ch >= 3) { out[q] = cur[s]; out[q + 1] = cur[s + 1]; out[q + 2] = cur[s + 2]; out[q + 3] = ch === 4 ? cur[s + 3] : 255; }
      else { out[q] = out[q + 1] = out[q + 2] = cur[s]; out[q + 3] = ch === 2 ? cur[s + 1] : 255; }
    }
    prev.set(cur);
  }
  return { width, height, rgba: out };
}
