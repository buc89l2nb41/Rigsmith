// 표면 점 뽑기: 격자 점 중 표면 가까운 점을 거리 기울기 방향으로 표면 위에 옮깁니다(뉴턴 2번).
// 메시를 뽑기 전, 검사기가 정점 대신 씁니다. 손처럼 가는 곳은 따로 촘촘한 격자로 뽑습니다.
import type { Vec3 } from './math.ts';
import { type PreparedPart, sceneDistance } from './parts.ts';

export function surfacePoints(pps: PreparedPart[], lo: Vec3, hi: Vec3, step: number, out: Vec3[] = []): Vec3[] {
  const e = step * 0.05;
  const grad = (p: Vec3): Vec3 => [
    sceneDistance(pps, [p[0] + e, p[1], p[2]]) - sceneDistance(pps, [p[0] - e, p[1], p[2]]),
    sceneDistance(pps, [p[0], p[1] + e, p[2]]) - sceneDistance(pps, [p[0], p[1] - e, p[2]]),
    sceneDistance(pps, [p[0], p[1], p[2] + e]) - sceneDistance(pps, [p[0], p[1], p[2] - e]),
  ];
  const nx = Math.round((hi[0] - lo[0]) / step);
  const ny = Math.round((hi[1] - lo[1]) / step);
  const nz = Math.round((hi[2] - lo[2]) / step);
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) for (let k = 0; k <= nz; k++) {
    let p: Vec3 = [lo[0] + i * step, lo[1] + j * step, lo[2] + k * step];
    let d = sceneDistance(pps, p);
    if (Math.abs(d) > step * 0.5) continue;
    for (let it = 0; it < 2; it++) {
      const g = grad(p);
      const gl = Math.hypot(g[0], g[1], g[2]);
      if (gl === 0) break;
      p = [p[0] - (d * g[0]) / gl, p[1] - (d * g[1]) / gl, p[2] - (d * g[2]) / gl];
      d = sceneDistance(pps, p);
    }
    if (Math.abs(d) < step * 0.02) out.push(p);
  }
  return out;
}
