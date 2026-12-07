// 생성 가이드: 설계 JSON에서 "이 뼈대에 잘 맞는 이미지·3D 메시"를 만들기 위한 요청 문장과 주의사항을 씁니다.
// 생성 AI를 부르지 않고 규칙으로 씁니다(같은 설계 = 같은 문장). 규칙은 실제로 겪은 문제에서 왔습니다(기획서 7.3.1):
//  - 네 손가락이 붙어 나옴 → 손가락 사이 틈을 요청
//  - 허벅지 안쪽이 붙어 나옴 → 두 다리 사이 틈을 요청
//  - 배경까지 물체로 생성됨 → 단색·대비 배경, 바닥 그림자 없음
//  - 헐렁한 옷은 부피가 크게 잡힘 → 몸에 붙는 옷
//  - 몸 뒤쪽 부품(꼬리)은 정면에서 안 보임 → 옆면·3/4 그림도 요청
import type { CreatureBuild } from './creature.ts';
import { type Design, buildFromDesign, designHeight, hexToRgb } from './design.ts';
import type { HumanoidParams } from './humanoid.ts';
import { type Vec3, v3 } from './math.ts';
import { plantBoneNames } from './planted.ts';
import { templateOf } from './templates/index.ts';

export interface GenerationGuide {
  name: string;
  template: string;
  /** 이미지 생성용 영어 요청 문장(보기마다) */
  imagePrompts: { view: string; prompt: string }[];
  /** 피해야 할 것(영어, 쉼표로 나열) */
  negative: string;
  /** 3D 생성(이미지 → 메시)에 넣을 때의 권장 사항 */
  meshSettings: { tool: string; items: string[] }[];
  /** 사람이 읽는 한국어 주의사항 */
  notes: string[];
  /** 위를 모두 묶은 Markdown */
  markdown: string;
}

const COLOR_NAMES: [string, number[]][] = [
  ['black', [20, 20, 22]], ['charcoal gray', [60, 60, 64]], ['dark gray', [90, 90, 95]], ['gray', [128, 128, 130]], ['light gray', [175, 175, 178]], ['white', [240, 240, 240]],
  ['navy blue', [30, 40, 80]], ['blue', [50, 90, 180]], ['light blue', [150, 185, 225]], ['teal', [40, 130, 130]], ['green', [60, 140, 70]], ['olive green', [120, 130, 70]],
  ['dark brown', [70, 45, 30]], ['brown', [130, 85, 55]], ['light brown', [160, 122, 95]], ['tan', [195, 160, 120]], ['beige', [225, 205, 175]], ['light skin tone', [235, 200, 180]], ['medium skin tone', [200, 150, 120]],
  ['dark skin tone', [120, 80, 60]], ['red', [190, 50, 45]], ['coral red', [200, 95, 85]], ['orange', [225, 135, 55]], ['yellow', [230, 200, 70]], ['purple', [120, 80, 150]], ['pink', [230, 160, 180]],
];
/** "#rrggbb" → 가장 가까운 영어 색 이름 */
export function colorName(hex: string): string {
  const c = [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16));
  let best = COLOR_NAMES[0][0], bd = Infinity;
  for (const [n, rgb] of COLOR_NAMES) { const d = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2; if (d < bd) { bd = d; best = n; } }
  return best;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const linToHex = (c: Vec3) => '#' + c.map((x) => Math.round(Math.max(0, Math.min(1, x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)) * 255).toString(16).padStart(2, '0')).join('');

/** 월드 방향 → "pointing backward and slightly down" 같은 말 */
function directionWords(d: Vec3): string {
  const n = v3.norm(d);
  const parts: string[] = [];
  const word = (v: number, pos: string, neg: string) => { const a = Math.abs(v); if (a > 0.75) parts.push(v > 0 ? pos : neg); else if (a > 0.3) parts.push(`slightly ${v > 0 ? pos : neg}`); };
  word(n[2], 'forward', 'backward');
  word(n[1], 'up', 'down');
  word(n[0], "to the character's left", "to the character's right");
  return parts.length ? `pointing ${parts.join(' and ')}` : 'pointing outward';
}

/** 부모 본 + 뿌리 높이 → 몸의 자리 말 */
function locationWords(parent: string, root: Vec3, b: CreatureBuild): string {
  const side = root[0] > 0.02 ? "left " : root[0] < -0.02 ? "right " : '';
  const pb = b.skeleton.bones.find((x) => x.name === parent);
  const rel = pb ? v3.sub(root, pb.head) : ([0, 0, 0] as Vec3);
  if (parent === 'Head') {
    const len = pb ? v3.len(v3.sub(pb.tail, pb.head)) : 0.2;
    if (rel[1] > 0.8 * len) return 'the top of the head';
    if (Math.abs(rel[0]) > 0.3 * len) return `the ${side}side of the head`;
    return rel[2] < 0 ? 'the back of the head' : 'the face';
  }
  if (parent === 'Hips') return rel[2] < 0 ? 'the lower back (tailbone)' : 'the front of the hips';
  if (parent === 'Spine' || parent === 'Chest') return rel[2] < 0 ? 'the upper back' : 'the chest';
  if (parent === 'Neck') return 'the neck';
  if (/UpperArm|LowerArm|Shoulder/.test(parent)) return `the ${side}arm`;
  if (/Hand/.test(parent)) return `the ${side}hand`;
  if (/UpperLeg|LowerLeg/.test(parent)) return `the ${side}leg`;
  if (/Foot|Toes/.test(parent)) return `the ${side}foot`;
  if (/_\d+$/.test(parent)) {
    const base = parent.replace(/_\d+$/, '');
    const m = /^(.*?)(L|R)$/.exec(base);
    const words = (m ? `${m[2] === 'L' ? 'left' : 'right'} ${m[1]}` : base).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return `the tip of the ${words}`;
  }
  return `the ${parent.toLowerCase()}`;
}

/** 심은 사슬 하나를 영어 문장으로 */
function describePlant(d: Design, b: CreatureBuild, i: number, H: number): { text: string; behind: boolean } {
  const s = d.plants[i];
  const names = plantBoneNames(s);
  const first = b.skeleton.bones.find((x) => x.name === names[0]);
  const last = b.skeleton.bones.find((x) => x.name === names[names.length - 1]);
  if (!first || !last) return { text: '', behind: false };
  const dir = v3.sub(last.tail, first.head);
  const size = s.length / H;
  const thick = s.radiusRoot * 2 > 0.08 ? 'thick' : s.radiusRoot * 2 > 0.03 ? 'medium-thick' : 'thin';
  const lenWord = size > 0.25 ? 'long' : size > 0.1 ? 'medium-length' : 'short';
  const kind = /hair|pony|braid/i.test(s.name) ? 'ponytail of hair' : /tail/i.test(s.name) ? 'tail' : /ear/i.test(s.name) ? 'ear' : /antenna/i.test(s.name) ? 'antenna' : /horn/i.test(s.name) ? 'horn' : /wing/i.test(s.name) ? 'wing-like appendage' : 'appendage';
  const taper = s.radiusTip < s.radiusRoot * 0.6 ? 'tapering to a point' : 'of even thickness';
  const color = colorName(linToHex(s.color));
  const text = `a ${lenWord} ${thick} ${color} ${kind} (about ${pct(size)} of body height) attached to ${locationWords(s.parent, first.head, b)}, ${directionWords(dir)}, ${taper}`;
  return { text, behind: first.head[2] < -0.02 || dir[2] < -0.3 };
}

const COMMON_NEGATIVE = [
  'background scenery', 'floor shadow', 'cast shadow', 'busy background', 'gradient vignette', 'multiple characters', 'cropped body', 'cut-off limbs',
  'strong perspective', 'fisheye', 'motion blur', 'text', 'watermark', 'logo', 'props', 'holding objects', 'weapons',
];

export function generationGuide(d: Design): GenerationGuide {
  const b = buildFromDesign(d);
  const tpl = templateOf(d.template);
  const H = designHeight(d, b);
  const pal = Object.fromEntries(Object.entries(d.palette).map(([k, v]) => [k, colorName(v)]));
  const plants = d.plants.map((_, i) => describePlant(d, b, i, H)).filter((x) => x.text);
  const anyBehind = plants.some((p) => p.behind);
  const plantText = plants.length ? ` The character has ${plants.map((p) => p.text).join('; ')}. Every one of these is held away from the body and does not touch any other body part.` : '';
  const style = 'Clean 3D-model reference sheet style, semi-realistic, even soft studio lighting, plain uniform light-gray background (#d9d9d9) with high contrast to the subject, no floor shadow, orthographic-looking camera, whole subject visible with margin on all sides.';
  const imagePrompts: { view: string; prompt: string }[] = [];
  const notes: string[] = [];
  let negative = [...COMMON_NEGATIVE];

  if (d.template === 'humanoid') {
    const p = d.body as unknown as HumanoidParams;
    const heads = H / p.headHeight;
    const legShare = p.legLength / H;
    const span = (p.shoulderWidth + 2 * (p.armLength + 0.17)) / H;
    const build = p.limbThickness > 0.19 || p.torsoDepth > 0.26 ? 'stocky, broad' : p.limbThickness < 0.13 ? 'slim' : 'average';
    const body = `one adult person, ${build} build, about ${Math.round(H * 100)} cm tall, about ${heads.toFixed(1)} heads tall, legs about ${pct(legShare)} of total height, arm span about ${pct(span)} of height`;
    const clothes = `with a ${pal.skin.replace(/ skin tone$/, '')} skin tone, wearing a fitted ${pal.shirt} short-sleeve shirt, fitted ${pal.pants} long pants and ${pal.shoes} shoes`;
    const pose = 'standing in a strict T-pose: arms straight out horizontally at shoulder height, palms facing down, fingers spread apart with a clear visible gap between every finger, thumb separated from the hand, feet shoulder-width apart with a clear gap between the thighs all the way up to the crotch, knees straight, looking straight ahead';
    imagePrompts.push({ view: 'front', prompt: `Full-body front view of ${body}, ${clothes}, ${pose}.${plantText} Hair short or tied so it does not cover the neck or shoulders. ${style}` });
    imagePrompts.push({ view: 'side', prompt: `Full-body side view (facing right) of the same character, same T-pose, arms pointing toward and away from the camera, ${clothes}.${plantText} ${style}` });
    if (anyBehind) imagePrompts.push({ view: 'three-quarter back', prompt: `Full-body three-quarter back view of the same character in the same T-pose, showing the back clearly.${plantText} ${style}` });
    negative = [...negative, 'A-pose', 'arms down', 'arms bent', 'crossed arms', 'hands in pockets', 'fists', 'merged fingers', 'fingers touching', 'mitten hands', 'legs together', 'thighs touching', 'crossed legs', 'loose clothing', 'baggy pants', 'skirt', 'dress', 'cape', 'coat tails', 'scarf', 'long hair covering shoulders', 'backpack'];
    notes.push(
      'T포즈(팔 수평, 손바닥 아래)로 받습니다. 툴의 기본 자세와 같아서 뼈대를 맞추기 쉽습니다.',
      '손가락 사이에 틈이 보여야 합니다. 시험에서 네 손가락이 붙어 나와 손 하나로 묶었습니다.',
      '두 다리 사이에 가랑이까지 틈이 보여야 합니다. 시험에서 허벅지 안쪽(70~85cm)이 붙어 나와 웨이트가 양쪽 다리로 샜습니다.',
      '옷은 몸에 붙는 것으로 합니다. 헐렁한 옷·치마·망토는 다리 사이를 메우고 부피(질량)를 키웁니다.',
      `비율 기준: 키 ${Math.round(H * 100)}cm, 머리 ${heads.toFixed(1)}개 키, 다리가 키의 ${pct(legShare)}. 생성 뒤 가져오기에서 팔 길이와 팔 높이는 메시에 맞추고, 키·다리는 이 설계 값을 씁니다.`,
    );
  } else {
    const t = d.template;
    const body = t === 'radial'
      ? `an octopus-like creature with ${Math.round(d.body.arms)} arms spread out radially and evenly around the body, ${d.body.mantleHeight > 0.01 ? 'a rounded head-like mantle on top' : 'a flat star-shaped body'}, every arm clearly separated from its neighbors, arms not overlapping or crossing, arm tips not touching anything`
      : t === 'legs'
        ? `a ${d.body.legStyle >= 0.5 ? 'four-legged animal-like' : 'spider-like'} creature with ${Math.round(d.body.legPairs) * 2} legs (${Math.round(d.body.legPairs)} pairs) ${d.body.legStyle >= 0.5 ? 'standing straight under the body' : 'spread out to the sides'}, each leg clearly separated, legs not crossing or touching each other${d.body.abdomen > 0 ? ', a large rounded abdomen at the back' : ''}`
        : t === 'chain'
          ? (d.body.upright >= 0.5 ? 'a single upright tentacle growing from the ground, slightly curved, not touching itself' : 'a snake lying stretched out almost straight on the ground, body not coiled, not touching itself')
          : t === 'spineWave'
            ? 'a fish seen from the side, body straight, fins spread out clearly, tail fin fully visible'
            : `a tree-like branching creature: one trunk splitting into ${Math.round(d.body.branches)} branches, ${Math.round(d.body.depth)} levels deep, branches spread apart and not touching each other`;
    const colors = Object.entries(pal).map(([k, v]) => `${v} ${k === 'body' ? 'body' : 'accents'}`).join(' and ');
    const view = t === 'spineWave' ? 'Side view' : t === 'chain' && d.body.upright < 0.5 ? 'View from above at about 45 degrees' : 'Three-quarter view from slightly above';
    imagePrompts.push({ view: view.toLowerCase(), prompt: `${view} of ${body}, ${colors}, about ${Math.round(H * 100)} cm tall.${plantText} ${style}` });
    imagePrompts.push({ view: 'front', prompt: `Front view of the same creature, same pose.${plantText} ${style}` });
    negative = [...negative, 'overlapping limbs', 'tangled', 'coiled', 'limbs touching each other', 'curled up', 'partially hidden', 'water', 'splashes'];
    notes.push(
      `${tpl.label} 틀(${tpl.examples})입니다. 팔·다리·가지가 서로 닿으면 생성 메시에서 붙어 나와 웨이트가 샙니다. 서로 떨어진 자세로 받으세요.`,
      '가져오면 이 틀의 뼈대를 메시에 맞춥니다(다리: 바닥에 닿은 발·무릎, 방사형: 팔 수·각도, 척추 파동·사슬: 길이·굵기, 가지: 키·줄기 굵기). 위가 +Y인 메시로 받고, 다리는 바닥에 닿게, 문어 팔은 바닥에 펼친 자세로 받으세요.',
    );
  }
  if (anyBehind) notes.push('몸 뒤쪽에 붙은 부품(꼬리 등)이 있습니다. 정면 한 장으로는 안 보이므로 옆면·3/4 뒷면 그림을 같이 받아 3D 생성에 여러 장으로 넣으세요.');
  if (plants.length) notes.push(`심은 사슬 ${plants.length}개는 몸에 닿지 않게 떨어뜨린 자세로 요청합니다. 가져오면 대리 몸에도 같은 사슬이 있어, 생성 메시의 그 부위가 사슬 뼈 웨이트를 받습니다.`);
  notes.push('배경은 단색으로 합니다. 시험에서 회색 배경을 그대로 넣었더니 배경이 상자로 생성됐습니다. 가져오기 명령(photo-to-design)이 단색 배경을 지우지만, 처음부터 대비가 크면 더 깨끗합니다.');

  const meshSettings = [
    { tool: 'TRELLIS.2 (로컬, photo-to-design)', items: ['배경을 지운 PNG(투명)를 넣습니다. photo-to-design이 단색 배경을 지웁니다.', '해상도 512(8GB 그래픽카드), 면 수 50,000. 결과는 매번 조금씩 다르므로 마음에 드는 것을 원본 메시로 고정합니다.'] },
    { tool: '유료 이미지 → 3D 서비스 (부르기 전에 확인)', items: ['여러 장 입력(정면·옆면·뒷면)이 되면 위 요청 문장의 그림들을 함께 넣습니다.', '텍스처 켜기, 면 수 5만 안팎. 서비스 자체 리깅·자동 자세 고치기는 끕니다(뼈대·웨이트는 Rigsmith가 붙입니다).', '받은 GLB는 npm run import-mesh로 가져옵니다.'] },
  ];
  const md = [
    `# 생성 가이드: ${d.name} (${tpl.label})`,
    '',
    '설계 JSON에서 자동으로 쓴 요청 문장입니다. 이미지 생성기에 넣고, 나온 그림을 3D 생성(이미지 → 메시)에 넣습니다.',
    '',
    '## 이미지 요청 문장',
    ...imagePrompts.flatMap((x) => ['', `**${x.view}**`, '', '```text', x.prompt, '```']),
    '',
    '**피해야 할 것 (negative prompt)**',
    '',
    '```text',
    negative.join(', '),
    '```',
    '',
    '## 주의사항',
    ...notes.map((x) => `- ${x}`),
    '',
    '## 3D 생성 설정',
    ...meshSettings.flatMap((m) => [`- **${m.tool}**`, ...m.items.map((x) => `  - ${x}`)]),
    '',
    '## 다음 순서',
    `- 사진이 나오면: \`npm run photo-to-design -- <사진> --name ${d.name} --base <이 설계.json>\``,
    `- 3D GLB가 나오면: \`npm run import-mesh -- <생성.glb> --name ${d.name} --base <이 설계.json>\``,
    '',
  ].join('\n');
  return { name: d.name, template: d.template, imagePrompts, negative: negative.join(', '), meshSettings, notes, markdown: md };
}

export { hexToRgb };
