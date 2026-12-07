// 설계 크기 재기: 다시 보고 고치기에서 Claude Code에게 지금 설계의 실제 크기·비율을 숫자로 알려 줍니다.
// 로우폴리 부품별 메시(부품 겉면 위 정점)로 재므로 SDF를 뽑지 않아 빠릅니다. 단위 cm, 바닥 y = 0, 앞 +Z, 왼쪽 +X.
import type { Design } from './design.ts';
import { buildFromDesign } from './design.ts';
import { buildPieces } from './lowpoly.ts';

interface Box { lo: number[]; hi: number[] }
const cm = (m: number) => (m * 100).toFixed(1);

/** 본 이름 → 묶음 이름(다리는 쌍마다 왼쪽만, 심은 사슬은 이름, 나머지는 본 이름) */
function groupOf(bone: string, plantNames: string[]): string | null {
  const leg = /^(Leg|Arm)([LR])(\d+)_\d+$/.exec(bone);
  if (leg) return leg[2] === 'L' ? `${leg[1] === 'Leg' ? '다리' : '팔'} ${leg[3]}쌍(왼쪽)` : null;
  const plant = plantNames.find((n) => bone.startsWith(n + '_'));
  if (plant) return `심은 사슬 ${plant}`;
  return bone;
}

export function designMeasures(d: Design): string[] {
  const b = buildFromDesign(d);
  const names = b.skeleton.bones.map((x) => x.name);
  const pc = buildPieces(b.parts, names);
  const pos = pc.flat.mesh.positions;
  const plantNames = d.plants.map((p) => p.name);
  const boxes = new Map<string, Box>();
  const all: Box = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
  const grow = (bx: Box, i: number) => { for (let a = 0; a < 3; a++) { bx.lo[a] = Math.min(bx.lo[a], pos[i * 3 + a]); bx.hi[a] = Math.max(bx.hi[a], pos[i * 3 + a]); } };
  for (let i = 0; i < pos.length / 3; i++) {
    const bone = names[pc.skin.joints[i * 4]];
    grow(all, i);
    if (d.template === 'humanoid') continue;
    const g = groupOf(bone, plantNames);
    if (!g) continue;
    if (!boxes.has(g)) boxes.set(g, { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] });
    grow(boxes.get(g)!, i);
  }
  const L = all.hi[2] - all.lo[2], W = all.hi[0] - all.lo[0], H = all.hi[1];
  const lines = [
    `전체: 앞뒤 길이 ${cm(L)}cm, 좌우 폭 ${cm(W)}cm, 높이 ${cm(H)}cm (폭/길이 ${(W / L).toFixed(2)}, 높이/길이 ${(H / L).toFixed(2)}), 가장 낮은 점 y ${cm(all.lo[1])}cm`,
  ];
  const sorted = [...boxes.entries()].sort((a, b) => (b[1].hi[2] - b[1].lo[2]) * (b[1].hi[0] - b[1].lo[0]) - (a[1].hi[2] - a[1].lo[2]) * (a[1].hi[0] - a[1].lo[0])).slice(0, 12);
  for (const [g, bx] of sorted) {
    const l = bx.hi[2] - bx.lo[2], w = bx.hi[0] - bx.lo[0], h = bx.hi[1] - bx.lo[1];
    lines.push(`${g}: 길이 ${cm(l)}, 폭 ${cm(w)}, 두께 ${cm(h)}cm (전체 길이 몫 ${(l / L).toFixed(2)}·${(w / L).toFixed(2)}·${(h / L).toFixed(2)}), z ${cm(bx.lo[2])}~${cm(bx.hi[2])}, y ${cm(bx.lo[1])}~${cm(bx.hi[1])}, x ${cm(bx.lo[0])}~${cm(bx.hi[0])}`);
  }
  return lines;
}
