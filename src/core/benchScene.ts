// fps 측정용 부품 배치입니다. 사람형 틀(2단계 작업)이 나오기 전, 부품 수에 따른 레이마칭 비용을 재려고 씁니다.
// 몸통 두 덩어리 + 머리 + 팔다리 사슬로 부품 수를 맞춥니다. 같은 입력이면 같은 배치가 나옵니다.
import { type Vec3, quatFromYTo, v3 } from './math.ts';
import type { Part, ShapeKind } from './parts.ts';

const PALETTE: Vec3[] = [
  [0.80, 0.42, 0.32],
  [0.86, 0.62, 0.38],
  [0.45, 0.58, 0.78],
  [0.62, 0.74, 0.46],
  [0.78, 0.50, 0.66],
];

function creature(nParts: number, origin: Vec3, seedColor: number): Part[] {
  const parts: Part[] = [];
  const col = (i: number) => PALETTE[(seedColor + i) % PALETTE.length];
  const add = (shape: ShapeKind, position: Vec3, dir: Vec3, size: number[], k: number, c: number) => {
    parts.push({
      id: `p${parts.length}`,
      bone: `b${parts.length}`,
      shape,
      position: v3.add(origin, position),
      rotation: quatFromYTo(dir),
      size,
      color: col(c),
      k,
    });
  };
  add('ellipsoid', [0, 0.95, 0], [0, 1, 0], [0.17, 0.13, 0.12], 0.02, 0);
  add('roundBox', [0, 1.22, 0], [0, 1, 0], [0.19, 0.16, 0.11, 0.08], 0.08, 0);
  add('ellipsoid', [0, 1.58, 0], [0, 1, 0], [0.11, 0.13, 0.115], 0.05, 1);
  const remaining = Math.max(0, nParts - 3);
  // 팔다리 4개에 나눠 줍니다.
  const limbs: { start: Vec3; dir: Vec3; len: number; r: number }[] = [
    { start: [0.2, 1.36, 0], dir: v3.norm([1, -0.15, 0]), len: 0.62, r: 0.05 },
    { start: [-0.2, 1.36, 0], dir: v3.norm([-1, -0.15, 0]), len: 0.62, r: 0.05 },
    { start: [0.1, 0.9, 0], dir: v3.norm([0.12, -1, 0]), len: 0.86, r: 0.07 },
    { start: [-0.1, 0.9, 0], dir: v3.norm([-0.12, -1, 0]), len: 0.86, r: 0.07 },
  ];
  for (let li = 0; li < limbs.length; li++) {
    const n = Math.floor(remaining / 4) + (li < remaining % 4 ? 1 : 0);
    if (n === 0) continue;
    const L = limbs[li];
    // 사슬이 조금씩 휘도록 방향을 돌립니다.
    let p = L.start;
    let dir = L.dir;
    const seg = L.len / n;
    for (let s = 0; s < n; s++) {
      const r0 = L.r * (1 - 0.35 * (s / n));
      const r1 = L.r * (1 - 0.35 * ((s + 1) / n));
      const shape: ShapeKind = s % 2 === 0 ? 'roundCone' : 'capsule';
      add(shape, p, dir, shape === 'roundCone' ? [seg, r0, r1] : [seg, r0], s === 0 ? 0.06 : 0.025, 2 + (s % 2));
      p = v3.add(p, v3.scale(dir, seg));
      dir = v3.norm(v3.add(dir, [0, 0, 0.08 * (li % 2 === 0 ? 1 : -1)]));
    }
  }
  return parts;
}

/** nParts: 전체 부품 수, nCreatures: 생물 수(옆으로 나란히 섭니다). */
export function makeBenchScene(nParts: number, nCreatures = 1): Part[] {
  const out: Part[] = [];
  for (let c = 0; c < nCreatures; c++) {
    const n = Math.floor(nParts / nCreatures) + (c < nParts % nCreatures ? 1 : 0);
    const x = (c - (nCreatures - 1) / 2) * 1.5;
    for (const p of creature(n, [x, 0, 0], c * 2)) out.push({ ...p, id: `c${c}_${p.id}`, bone: `c${c}_${p.bone}` });
  }
  return out;
}
