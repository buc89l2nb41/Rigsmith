// 손가락 분리 검사.
// - 붙음: 이웃한 손가락의 같은 마디 가운데 두 점(엄지는 끝마디 가운데와 검지 축의 가장 가까운 점)을 잇는 선분을 0.1mm 간격으로 재서, 몸 밖(d > 0)인 구간이 없으면 붙은 것입니다.
//   틈(몸 밖 구간 길이)이 메시 격자 2칸보다 좁아도 실패입니다. 격자가 거칠면 내보낼 때 붙어 버리기 때문입니다.
// - 끊김: 손가락 마디마다 머리부터 꼬리까지 0.5mm 간격으로 재서, 모두 몸 안(d < 0)이어야 합니다.
// 선분 하나로 재므로, 선분에서 벗어난 곳(예: 손가락 위쪽)에서 붙은 경우는 놓칠 수 있습니다.
import { FINGERS } from '../humanoid.ts';
import { type Vec3, v3 } from '../math.ts';
import { type PreparedPart, sceneDistance } from '../parts.ts';
import type { Skeleton } from '../skeleton.ts';

/**
 * 손 부분 메시 격자 크기. 기준 손가락(지름 1.925cm)에서 2.1mm이고 손가락 굵기에 비례합니다(0.8~1.5배로 제한).
 * 내보내기는 이 격자 2칸을 메시 격자로 씁니다.
 */
export const handCellSize = (fingerDiameter: number) => 0.0021 * Math.min(1.5, Math.max(0.8, fingerDiameter / 0.01925));

export interface FingerPairResult { side: string; a: string; b: string; phalanx: string; gap: number; fused: boolean }
export interface FingerAxisResult { side: string; finger: string; broken: boolean; worstDepth: number }
export interface FingerReport {
  pairs: FingerPairResult[];
  axes: FingerAxisResult[];
  minGap: number;
  requiredGap: number;
  ok: boolean;
  reasons: string[];
}

const PH = ['Proximal', 'Intermediate', 'Distal'] as const;

export function checkFingers(sk: Skeleton, pps: PreparedPart[], cell: number): FingerReport {
  const byName = new Map(sk.bones.map((b) => [b.name, b]));
  const mid = (n: string): Vec3 => { const b = byName.get(n)!; return v3.scale(v3.add(b.head, b.tail), 0.5); };
  const requiredGap = 2 * cell;
  const pairs: FingerPairResult[] = [];
  const axes: FingerAxisResult[] = [];
  const reasons: string[] = [];

  for (const side of ['Left', 'Right']) {
    // 이웃 쌍: 엄지-검지, 검지-중지, 중지-약지, 약지-소지 (엄지는 첫 마디끼리만)
    for (let i = 0; i < FINGERS.length - 1; i++) {
      const a = FINGERS[i];
      const b = FINGERS[i + 1];
      // 엄지는 손바닥을 사이에 두고 검지와 마주 보므로, 같은 마디끼리 이으면 선분이 손바닥을 지나갑니다.
      // 그래서 엄지 끝마디 가운데에서 검지 축(첫 마디 시작~끝 마디 끝)의 가장 가까운 점까지 잽니다.
      const segs: { ph: string; pa: Vec3; pb: Vec3 }[] = [];
      if (a === 'Thumb') {
        const pa = mid(`${side}ThumbDistal`);
        const s0 = byName.get(`${side}${b}Proximal`)!.head;
        const s1 = byName.get(`${side}${b}Distal`)!.tail;
        const ab = v3.sub(s1, s0);
        const t = Math.max(0, Math.min(1, v3.dot(v3.sub(pa, s0), ab) / v3.dot(ab, ab)));
        segs.push({ ph: 'Distal↔축', pa, pb: v3.add(s0, v3.scale(ab, t)) });
      } else {
        for (const ph of PH) segs.push({ ph, pa: mid(`${side}${a}${ph}`), pb: mid(`${side}${b}${ph}`) });
      }
      for (const { ph, pa, pb } of segs) {
        const len = v3.len(v3.sub(pb, pa));
        const n = Math.max(2, Math.ceil(len / 0.0001));
        let outside = 0;
        for (let k = 0; k <= n; k++) {
          if (sceneDistance(pps, v3.add(pa, v3.scale(v3.sub(pb, pa), k / n))) > 0) outside++;
        }
        const gap = (outside / n) * len;
        const fused = outside === 0;
        pairs.push({ side, a, b, phalanx: ph, gap, fused });
        if (fused) reasons.push(`${side}${a}와 ${side}${b}가 붙었습니다(${ph}). body.fingerThickness를 줄이세요.`);
        else if (gap < requiredGap) reasons.push(`${side}${a}와 ${side}${b} 사이 틈(${ph}) ${(gap * 1000).toFixed(1)}mm가 필요한 ${(requiredGap * 1000).toFixed(1)}mm보다 좁습니다(내보낼 메시 격자 2칸이라 이보다 좁으면 붙어 버립니다). body.fingerThickness를 줄이거나 ${a === 'Thumb' ? 'body.fingerLength를 늘리세요(엄지·검지 사이는 손가락 길이를 따릅니다)' : 'body.fingerSpread를 키우세요'}.`);
      }
    }
    for (const f of FINGERS) {
      // 마디마다 머리 → 꼬리를 잽니다(엄지처럼 마디에서 꺾이는 손가락이 있어서, 뿌리~끝 한 줄로 재면 틀립니다).
      let worst = -Infinity;
      for (const ph of PH) {
        const b = byName.get(`${side}${f}${ph}`)!;
        const n = Math.max(2, Math.ceil(v3.len(v3.sub(b.tail, b.head)) / 0.0005));
        for (let s = 0; s <= n; s++) worst = Math.max(worst, sceneDistance(pps, v3.add(b.head, v3.scale(v3.sub(b.tail, b.head), s / n))));
      }
      const broken = worst >= 0;
      axes.push({ side, finger: f, broken, worstDepth: worst });
      if (broken) reasons.push(`${side}${f}가 중간에 끊겼습니다.`);
    }
  }
  const minGap = Math.min(...pairs.map((p) => p.gap));
  return { pairs, axes, minGap, requiredGap, ok: reasons.length === 0, reasons };
}
