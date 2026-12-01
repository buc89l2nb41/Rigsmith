// 틀 목록. 사람형은 1단계 코드(humanoid.ts, motion.ts)를 그대로 감싸고, 비사람형 다섯 가지를 더합니다.
import { type Animator, type Colors, type CreatureBuild, type PartEdit, type Params, type TemplateDef, type TemplateId, buildWithTemplate, checkCreatureIntact, defaultParams } from '../creature.ts';
import { DEFAULT_HUMANOID, HUMANOID_PARAM_RANGES, type BodyColors, type HumanoidParams, buildHumanoidSkeleton, checkTemplateIntact, defaultHumanoidParts, humanoidHeight } from '../humanoid.ts';
import { MotionRig } from '../motion.ts';
import type { PlantSpec } from '../planted.ts';
import type { Skeleton } from '../skeleton.ts';
import { branchTemplate } from './branch.ts';
import { chainTemplate } from './chain.ts';
import { legsTemplate } from './legs.ts';
import { radialTemplate } from './radial.ts';
import { spineWaveTemplate } from './spineWave.ts';

export const HUMANOID_LABELS: Record<keyof HumanoidParams, string> = {
  legLength: '다리 길이',
  torsoLength: '상체 길이',
  neckLength: '목 길이',
  headHeight: '머리 높이',
  armLength: '팔 길이 (어깨~손목)',
  shoulderWidth: '어깨 폭',
  torsoDepth: '몸통 두께 (가슴 앞뒤)',
  limbThickness: '팔다리 굵기 (허벅지 지름)',
  fingerLength: '손가락 길이 (가운뎃손가락)',
  fingerThickness: '손가락 굵기 (지름)',
  fingerSpread: '손가락 벌림 (도)',
};

class HumanoidAnimator implements Animator {
  private rig: MotionRig;
  constructor(sk: Skeleton, private p: HumanoidParams, plants: PlantSpec[]) { this.rig = new MotionRig(sk, plants); }
  get parents() { return this.rig.parents; }
  poseAt(t: number, mode: string, opt?: { armsDown?: number }) {
    return this.rig.poseAt(t, { mode: mode as 'still' | 'breathe' | 'walk', armsDown: opt?.armsDown ?? (mode === 'still' ? 0 : 1), height: humanoidHeight(this.p) });
  }
}

export const humanoidTemplate: TemplateDef = {
  id: 'humanoid',
  label: '사람형',
  examples: '사람, 사람 모양 캐릭터(다섯 손가락)',
  bindPose: 'T',
  params: (Object.keys(HUMANOID_PARAM_RANGES) as (keyof HumanoidParams)[]).map((k) => {
    const [min, max, step] = HUMANOID_PARAM_RANGES[k];
    return { key: k, label: HUMANOID_LABELS[k], unit: k === 'fingerSpread' ? 'deg' : 'm', min, max, step, default: DEFAULT_HUMANOID[k] };
  }),
  palette: [
    { key: 'skin', label: '피부', default: '#ebc5b1' },
    { key: 'shirt', label: '상의', default: '#a2bcdd' },
    { key: 'pants', label: '하의', default: '#9599aa' },
    { key: 'shoes', label: '신발', default: '#c4a28b' },
  ],
  clips: () => [{ name: 'Walk', mode: 'walk', period: 1.1 }, { name: 'Breathe', mode: 'breathe', period: 4 }],
  modes: () => [{ mode: 'still', label: '정지' }, { mode: 'breathe', label: '숨쉬기' }, { mode: 'walk', label: '걷기' }],
  build(p: Params, colors: Colors, helpers: boolean) {
    const hp = p as unknown as HumanoidParams;
    const skeleton = buildHumanoidSkeleton(hp, helpers);
    return { skeleton, specs: defaultHumanoidParts(skeleton, hp, colors as unknown as BodyColors) };
  },
  animator: (sk, p, plants) => new HumanoidAnimator(sk, p as unknown as HumanoidParams, plants),
};

export const TEMPLATES: Record<TemplateId, TemplateDef> = {
  humanoid: humanoidTemplate,
  chain: chainTemplate,
  radial: radialTemplate,
  legs: legsTemplate,
  spineWave: spineWaveTemplate,
  branch: branchTemplate,
};

export function templateOf(id: TemplateId): TemplateDef {
  const t = TEMPLATES[id];
  if (!t) throw new Error(`틀 ${id}이 없습니다.`);
  return t;
}

export function buildCreature(id: TemplateId, p: Params, plants: PlantSpec[], colors: Colors, helpers = true, parts: PartEdit[] = []): CreatureBuild {
  const t = templateOf(id);
  return buildWithTemplate(t, p, plants, colors, id === 'humanoid' ? helpers : false, parts);
}

/** 틀 본이 그대로이고 심은 본이 틀 아래에 매달려 있는지 */
export function checkIntact(b: CreatureBuild, colors: Colors): string[] {
  const base = b.template === 'humanoid'
    ? checkTemplateIntact({ ...b, specs: b.specs } as never, b.params as unknown as HumanoidParams)
    : checkCreatureIntact(templateOf(b.template), b, colors);
  return [...base, ...b.partErrors];
}

export { defaultParams };
