// 뼈 축 끊김 검사: 보조 본이 아닌 모든 본의 머리 → 꼬리 선분을 41점으로 재서, 모두 몸 안(d < 0)이어야 합니다.
// 부위 사이가 벌어져 몸이 두 덩어리로 갈라진 경우(예: 상체를 길게 하면 엉덩이와 허리 사이가 끊김)를 잡습니다.
import { v3 } from '../math.ts';
import { type PreparedPart, sceneDistance } from '../parts.ts';
import type { Skeleton } from '../skeleton.ts';

export function checkBoneAxes(sk: Skeleton, pps: PreparedPart[]): string[] {
  const reasons: string[] = [];
  for (const b of sk.bones) {
    if (b.helper) continue;
    let worst = -Infinity;
    for (let k = 0; k <= 40; k++) worst = Math.max(worst, sceneDistance(pps, v3.add(b.head, v3.scale(v3.sub(b.tail, b.head), k / 40))));
    if (worst >= 0) reasons.push(`${b.name} 뼈 위에서 몸이 끊겼습니다(몸 밖으로 ${(worst * 1000).toFixed(1)}mm).`);
  }
  return reasons;
}
