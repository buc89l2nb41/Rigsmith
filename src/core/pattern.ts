// 부품 무늬: 부품 색 위에 둘째 색을 무늬로 얹습니다(셰이더 src/render/shader.ts partColor와 같은 식).
//  - bands: 길이 방향(로컬 +Y)을 가로지르는 띠(벌·호랑이 꼬리)
//  - stripes: 길이 방향을 따라 도는 줄(수박·줄무늬 다리), count 줄
//  - spots: 점박이(무당벌레·표범), size는 점 사이 거리
//  - groove: 윤곽 껍질의 홈만 칠함(딱지날개 사이 줄을 어둡게)
// 무늬는 색만 바꾸고 모양·웨이트는 그대로입니다. GLB에는 정점색으로, 로우폴리 부품별에는 면 색으로 들어갑니다.
import { clamp, type Vec3 } from './math.ts';
import { profileGroove } from './profile.ts';

export type PatternKind = 'bands' | 'stripes' | 'spots' | 'groove';
export const PATTERN_KINDS: PatternKind[] = ['bands', 'stripes', 'spots', 'groove'];
export const PATTERN_ID: Record<PatternKind, number> = { bands: 1, stripes: 2, spots: 3, groove: 4 };

export interface PartPattern {
  kind: PatternKind;
  /** 선형 rgb(설계 JSON에는 "#rrggbb") */
  color: Vec3;
  /** 띠 간격·점 간격(m) */
  size?: number;
  /** 줄 수(stripes) */
  count?: number;
  /** 둘째 색이 차지하는 몫 0~1 (기본 0.5) */
  amount?: number;
}

const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** 둘째 색의 몫(0~1). q는 부품 로컬 점, size는 부품 크기 배열 */
export function patternFactor(pt: PartPattern, q: Vec3, partSize: number[]): number {
  const amount = clamp(pt.amount ?? 0.5, 0, 1);
  const s = Math.max(1e-4, pt.size ?? 0.05);
  switch (pt.kind) {
    case 'bands': {
      const f = 0.5 + 0.5 * Math.sin((2 * Math.PI * q[1]) / s);
      return smooth(1 - amount - 0.04, 1 - amount + 0.04, f);
    }
    case 'stripes': {
      const n = Math.max(1, Math.round(pt.count ?? 6));
      const f = 0.5 + 0.5 * Math.sin(n * Math.atan2(q[2], q[0]));
      return smooth(1 - amount - 0.04, 1 - amount + 0.04, f);
    }
    case 'spots': {
      const k = (2 * Math.PI) / s;
      const f = Math.sin(k * q[0] + 1.7 * Math.sin(0.7 * k * q[1])) * Math.sin(k * q[1] + 1.3) * Math.sin(1.1 * k * q[2] + 0.4 + 1.3 * Math.sin(0.6 * k * q[0]));
      const th = 0.6 - 0.6 * amount;
      return smooth(th - 0.03, th + 0.03, f);
    }
    case 'groove':
      return profileGroove(q, partSize);
  }
}

export function mixPattern(base: Vec3, pt: PartPattern | undefined, q: Vec3, partSize: number[]): Vec3 {
  if (!pt) return base;
  const f = patternFactor(pt, q, partSize);
  return [base[0] + (pt.color[0] - base[0]) * f, base[1] + (pt.color[1] - base[1]) * f, base[2] + (pt.color[2] - base[2]) * f];
}

/** 설계 값 확인(고칠 문장 목록). 색 문자열은 design.ts가 바꿉니다. */
export function patternErrors(at: string, o: Record<string, unknown>, shape?: string): string[] {
  const e: string[] = [];
  if (!PATTERN_KINDS.includes(o.kind as PatternKind)) e.push(`${at}.pattern.kind는 ${PATTERN_KINDS.map((x) => `"${x}"`).join(', ')} 중 하나입니다.`);
  if (o.kind === 'groove' && shape !== undefined && shape !== 'profile') e.push(`${at}.pattern.kind "groove"는 shape "profile"(홈이 있는 윤곽 껍질)에만 씁니다.`);
  if (o.size !== undefined && !(typeof o.size === 'number' && o.size >= 0.003 && o.size <= 1)) e.push(`${at}.pattern.size는 0.003~1m입니다.`);
  if (o.count !== undefined && !(Number.isInteger(o.count) && (o.count as number) >= 1 && (o.count as number) <= 24)) e.push(`${at}.pattern.count는 1~24 정수입니다.`);
  if (o.amount !== undefined && !(typeof o.amount === 'number' && o.amount >= 0 && o.amount <= 1)) e.push(`${at}.pattern.amount는 0~1입니다.`);
  for (const k of Object.keys(o)) if (!['kind', 'color', 'size', 'count', 'amount'].includes(k)) e.push(`${at}.pattern에 알 수 없는 항목 "${k}"입니다.`);
  return e;
}
