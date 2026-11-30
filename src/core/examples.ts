// 검사·스크린샷에 쓰는 예시 심은 본(단위 m). 기본 사람형 기준으로 자리를 잡았고, 체형이 바뀌면 뿌리가 표면에 다시 붙습니다.
import type { PlantSpec } from './planted.ts';

const n = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};

export const EXAMPLE_PLANTS: PlantSpec[] = [
  {
    name: 'Ponytail', parent: 'Head', offset: [0.0, 0.1488, -0.0875], direction: n(0, -0.35, -1),
    length: 0.35, segments: 6, radiusRoot: 0.0227, radiusTip: 0.007, droop: 0.28,
    color: [0.32, 0.2, 0.14], motion: { kind: 'sway', stiffness: 0.4, damping: 0.25, gravity: 1 },
  },
  {
    name: 'Tail', parent: 'Hips', offset: [0.0, 0.0525, -0.0875], direction: n(0, -0.15, -1),
    length: 0.56, segments: 8, radiusRoot: 0.035, radiusTip: 0.0088, droop: 0.1,
    color: [0.62, 0.45, 0.3], motion: { kind: 'sway', stiffness: 0.6, damping: 0.3, gravity: 0.5 },
  },
  {
    name: 'EarL', parent: 'Head', offset: [0.0875, 0.175, 0.0], direction: n(1, 0.9, 0),
    length: 0.0875, segments: 1, radiusRoot: 0.021, radiusTip: 0.0088, droop: 0,
    color: [0.83, 0.56, 0.44], motion: { kind: 'none' },
  },
  {
    name: 'EarR', parent: 'Head', offset: [-0.0875, 0.175, 0.0], direction: n(-1, 0.9, 0),
    length: 0.0875, segments: 1, radiusRoot: 0.021, radiusTip: 0.0088, droop: 0,
    color: [0.83, 0.56, 0.44], motion: { kind: 'none' },
  },
  {
    name: 'Antenna', parent: 'EarL_1', offset: [0.0, 0.0525, 0.0], direction: n(0, 1, 0.3),
    length: 0.105, segments: 3, radiusRoot: 0.007, radiusTip: 0.0053, droop: 0,
    color: [0.9, 0.75, 0.3], motion: { kind: 'spin', speed: 0.5 },
  },
];

import type { HumanoidParams } from './humanoid.ts';

/** 검사·측정·스크린샷에 쓰는 예시 체형(단위 m). 키 = 다리 + 상체 + 목 + 머리 높이 */
export const EXAMPLE_BODIES: { name: string; params: Partial<HumanoidParams> }[] = [
  { name: '기본', params: {} },
  { name: '땅딸막', params: { legLength: 0.48, torsoLength: 0.43, neckLength: 0.06, headHeight: 0.3, armLength: 0.45, shoulderWidth: 0.42, torsoDepth: 0.3, limbThickness: 0.22 } },
  { name: '길쭉', params: { legLength: 1.05, torsoLength: 0.66, neckLength: 0.11, headHeight: 0.24, armLength: 0.7, shoulderWidth: 0.33, torsoDepth: 0.175, limbThickness: 0.12 } },
  { name: '다리만 김', params: { legLength: 1.2 } },
  { name: '목 김', params: { neckLength: 0.22 } },
  { name: '손가락 굵고 벌림', params: { fingerThickness: 0.029, fingerSpread: 20 } },
  { name: '손가락 가늘고 모음', params: { fingerThickness: 0.0115, fingerSpread: 0, fingerLength: 0.147 } },
  { name: '작은 아이', params: { legLength: 0.3, torsoLength: 0.26, neckLength: 0.03, headHeight: 0.21, armLength: 0.3, shoulderWidth: 0.25, torsoDepth: 0.16, limbThickness: 0.1, fingerLength: 0.07, fingerThickness: 0.013 } },
];
