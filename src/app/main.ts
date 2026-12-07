import { makeBenchScene } from '../core/benchScene.ts';
import { type BodyColors, DEFAULT_COLORS, DEFAULT_HUMANOID, HEIGHT_PARTS, HUMANOID_PARAM_RANGES, type HumanoidParams, humanoidHeight, withHeight } from '../core/humanoid.ts';
import { type Animator, type Colors, type CreatureBuild, type ParamDef, type PartEdit, type Params, TEMPLATE_IDS, type TemplateId } from '../core/creature.ts';
import { HUMANOID_LABELS, TEMPLATES, buildCreature, checkIntact, defaultParams, templateOf } from '../core/templates/index.ts';
import { type Vec3, mat3MulVec, quatToMat3, v3 } from '../core/math.ts';
import { type MotionSpec, cloneMotion, withMotions } from '../core/customMotion.ts';
import { partExtent, prepareParts, sceneDistance } from '../core/parts.ts';
import { type MotionRule, PLANT_LIMITS, type PlantSpec, plantBoneNames, plantFromSurface, retargetTip } from '../core/planted.ts';
import { type PosedSkeleton, applyXf, invertXf, poseParts, posedSkeleton, solvePose } from '../core/pose.ts';
import { type Part } from '../core/parts.ts';
import { boneIndex } from '../core/skeleton.ts';
import { quatRotate } from '../core/math.ts';
import { type Mesh, extractMesh } from '../core/mesh.ts';
import { JOINT_TESTS, type JointTest, type SkinData, computeSkinData, jointTestPose, measureJoint } from '../core/skinning.ts';
import { MeshView } from '../render/meshView.ts';
import { STYLE_LABEL, type Style, buildPieces } from '../core/lowpoly.ts';
import { DEFAULT_SPRITE_OPTIONS, type SpriteMeta, type SpriteOptions, renderSpriteSheet } from '../render/sprites.ts';
import { createHashLike } from '../core/checks/hash.ts';
import { generationGuide } from '../core/genPrompt.ts';
import { type Design, defaultDesign, defaultPalette, designRadius, hexToRgb, parseDesign, rgbToHex, serializeDesign } from '../core/design.ts';
import { type HelperShape, helperOptions, helperTriples, jointPlanes, prepareWeights, weightsAt } from '../core/weights.ts';
import { initUi, toast } from './ui.ts';
import { type Camera, RaymarchRenderer, type StyleParams, type ViewParams, cameraBasis, screenRay, worldToScreen } from '../render/raymarch.ts';

// ?render: 그림 전용(MCP 그림 도구가 씀). 패널을 숨깁니다.
if (new URLSearchParams(location.search).has('render')) document.body.classList.add('render-only');
const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new RaymarchRenderer(canvas);
renderer.renderScale = 0.75;
const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;

const cam: Camera = { target: [0, 0.95, 0], yaw: 0.45, pitch: 0.1, distance: 3.2, fovY: 0.75 };
const style: StyleParams = { noiseAmp: 0.0006, noiseFreq: 40, jelly: 0.3 };
const view: ViewParams = { mode: 'surface', selectedBone: -1, showSkeleton: true };
/** 틀(사람형, 사슬, 방사형, 다리, 척추 파동, 가지) */
let template: TemplateId = 'humanoid';
let params: Params = { ...DEFAULT_HUMANOID } as unknown as Params;
const hp = () => params as unknown as HumanoidParams;
let planted: PlantSpec[] = [];
let useHelpers = true;
/** 몸 색(설계 JSON palette, 선형 rgb). 기본은 틀의 색입니다. */
let bodyColors: Colors = DEFAULT_COLORS as unknown as Colors;
/** 생성 메시 원본(style generated): 뼈대 없는 GLB 바이트와 설계에 적을 파일 이름·해시 */
let genSource: { bytes: Uint8Array; file: string; hash: string; foldFingers: boolean; template: TemplateId } | null = null;
const srcMsg = () => (surfaceStyle === 'generated' && genSource ? { sourceBytes: genSource.bytes, foldFingers: genSource.foldFingers } : {});
/** 자유 부품(설계 JSON parts). 지금은 설계 파일로만 넣습니다. */
let partEdits: PartEdit[] = [];
/** 사용자 움직임(설계 JSON motions). 틀 움직임 버튼 뒤에 붙습니다. */
let motions: MotionSpec[] = [];
/** 지금 틀 + 사용자 움직임 */
const tplNow = () => withMotions(templateOf(template), motions);
let build: CreatureBuild = buildCreature(template, params, planted, bodyColors, useHelpers, partEdits);
/** 마지막으로 클릭한 몸 표면 자리. 본 심기의 뿌리가 됩니다. */
let lastHit: { bone: number; point: Vec3; normal: Vec3 } | null = null;
/** 고른 심은 사슬의 번호(planted 안), 없으면 -1 */
let selectedPlant = -1;
// 움직임
let rig: Animator = tplNow().animator(build.skeleton, params, planted);
let motionMode = 'still';
let armsDown = 0;
let animTime = 0;
let posed: PosedSkeleton | null = null;
/** 지금 화면에 그린(자세가 적용된) 부품. 클릭 판정이 씁니다. */
let currentParts: Part[] = build.parts;
// 관절 비교
const meshView = new MeshView(renderer.gl);
const cmp = { highlight: true, on: false, test: 'elbow' as JointTest, amount: 1, mesh: null as Mesh | null, sd: null as SkinData | null, dirty: true };
// 표면 스타일. 클레이는 레이마칭으로, 로우폴리는 GLB와 같은 메시를 LBS로 그립니다.
let surfaceStyle: Style = 'clay';
const lp = { ready: false, triangles: 0, verts: 0, info: '', worker: null as Worker | null, job: 0, timer: 0 };

const PARAM_LABEL: Record<keyof HumanoidParams, string> = HUMANOID_LABELS;
const PARAM_GROUPS: [string, (keyof HumanoidParams)[]][] = [
  ['키를 이루는 길이 (더한 값이 키)', [...HEIGHT_PARTS]],
  ['폭과 굵기', ['armLength', 'shoulderWidth', 'torsoDepth', 'limbThickness']],
  ['손가락', ['fingerLength', 'fingerThickness', 'fingerSpread']],
];
const HEIGHT_RANGE: [number, number] = [0.8, 2.6];
/** 바닥 위 높이(m): 사람형은 키, 비사람형은 부품 맨 위 */
let creatureTop = 0;
const bodyHeight = () => (template === 'humanoid' ? humanoidHeight(hp()) : creatureTop);
/** 카메라를 몸 크기에 맞춥니다. */
function frameCamera(distance = true) {
  const r = designRadius(currentDesign(), build);
  const size = Math.max(bodyHeight(), 1.3 * r);
  if (distance) cam.distance = Math.max(0.7, size * 1.8);
  cam.target = [0, Math.min(bodyHeight() * 0.54, size * 0.45), 0];
}

function rebuild(keepTarget = false) {
  const prevName = build.skeleton.bones[view.selectedBone]?.name;
  build = buildCreature(template, params, planted, bodyColors, useHelpers, partEdits);
  rig = tplNow().animator(build.skeleton, params, planted);
  creatureTop = build.parts.reduce((m, p) => Math.max(m, p.position[1] + partExtent(p)), 0);
  refreshMotionButtons();
  cmp.dirty = true;
  if (cmp.on) scheduleCompareRebuild();
  if (surfaceStyle !== 'clay') rebuildLowpoly();
  applyPose();
  scheduleSnapshot();
  if (!keepTarget) frameCamera(false);
  refreshBoneSelect();
  view.selectedBone = prevName ? build.skeleton.bones.findIndex((b) => b.name === prevName) : -1;
  ($<HTMLSelectElement>('bone')).value = String(view.selectedBone);
  refreshOverlay();
  const errs = checkIntact(build, bodyColors);
  $('plantErrors').textContent = errs.join(' ');
  updateStats();
}

function refreshBoneSelect() {
  const sel = $<HTMLSelectElement>('bone');
  sel.innerHTML = `<option value="-1">(없음)</option>` + build.skeleton.bones.map((b, i) => `<option value="${i}">${b.name}</option>`).join('');
}

/** 고른 본(심은 사슬이면 사슬 전체)을 노랗게 칠합니다. */
function refreshOverlay() {
  const sel = new Set<number>([view.selectedBone]);
  if (selectedPlant >= 0 && planted[selectedPlant]) {
    for (const n of plantBoneNames(planted[selectedPlant])) sel.add(build.skeleton.bones.findIndex((b) => b.name === n));
  }
  renderer.setSkeleton(overlaySkeleton(), sel, build.templateBoneCount);
}

/** 자세가 있으면 자세 뼈대. IK 타깃 보조 본은 자세의 손끝·발목 자리에 그립니다. */
function overlaySkeleton() {
  if (!posed) return build.skeleton;
  const sk = posedSkeleton(build.skeleton, posed);
  const at = (n: string) => sk.bones.find((x) => x.name === n);
  return {
    bones: sk.bones.map((bn) => {
      const m = /^(Left|Right)(Hand|Foot)IK$/.exec(bn.name);
      if (!m) return bn;
      const src = at(m[2] === 'Hand' ? `${m[1]}Hand` : `${m[1]}LowerLeg`);
      if (!src) return bn;
      const lift = v3.len(v3.sub(bn.tail, bn.head));
      return { ...bn, head: src.tail, tail: v3.add(src.tail, [0, lift, 0]) };
    }),
  };
}

/** 지금 시간의 자세를 풀어 부품과 뼈대 겹쳐 그리기를 갱신합니다. */
// 공 떨어뜨리기(미리보기 전용): 공은 중력으로 떨어져 땅과 몸에 튕기고, 촉수·팔(XPBD)은 공을 피해 휩니다.
const ball = { on: false, pos: [0, 0, 0] as Vec3, vel: [0, 0, 0] as Vec3, r: 0.1, until: 0 };
function dropBall() {
  const size = Math.max(bodyHeight(), 1.3 * designRadius(currentDesign(), build));
  ball.r = Math.max(0.03, 0.1 * size);
  ball.pos = [0.38 * size, bodyHeight() + ball.r + 0.3 * size, 0.18 * size];
  ball.vel = [0, 0, 0];
  ball.on = true;
  ball.until = animTime + 8;
}
function stepBall(dt: number) {
  if (!ball.on) return;
  if (animTime > ball.until) { ball.on = false; return; }
  ball.vel[1] -= 9.8 * dt;
  ball.pos = v3.add(ball.pos, v3.scale(ball.vel, dt));
  if (ball.pos[1] < ball.r) { ball.pos[1] = ball.r; ball.vel = [ball.vel[0] * 0.8, Math.abs(ball.vel[1]) * 0.45, ball.vel[2] * 0.8]; }
  // 몸 표면에 튕김(부품 SDF의 기울기 방향으로 밀어냄)
  const pps = prepareParts(currentParts.filter((p) => p.id !== '__ball'));
  const d = sceneDistance(pps, ball.pos) - ball.r;
  if (d < 0) {
    const e = 1e-3;
    const n = v3.norm([
      sceneDistance(pps, v3.add(ball.pos, [e, 0, 0])) - sceneDistance(pps, v3.sub(ball.pos, [e, 0, 0])),
      sceneDistance(pps, v3.add(ball.pos, [0, e, 0])) - sceneDistance(pps, v3.sub(ball.pos, [0, e, 0])),
      sceneDistance(pps, v3.add(ball.pos, [0, 0, e])) - sceneDistance(pps, v3.sub(ball.pos, [0, 0, e])),
    ]);
    ball.pos = v3.add(ball.pos, v3.scale(n, -d));
    const vn = v3.dot(ball.vel, n);
    if (vn < 0) ball.vel = v3.scale(v3.sub(ball.vel, v3.scale(n, 1.4 * vn)), 0.85);
  }
}

function applyPose() {
  const pose = rig.poseAt(animTime, motionMode, { armsDown });
  posed = solvePose(build.skeleton, pose, rig.parents);
  currentParts = poseParts(build.parts, boneIndex(build.skeleton), posed);
  rig.colliders = ball.on ? [{ c: ball.pos, r: ball.r }] : [];
  if (ball.on) currentParts = [...currentParts, { id: '__ball', bone: build.skeleton.bones[0].name, shape: 'ellipsoid', position: ball.pos, rotation: [0, 0, 0, 1], size: [ball.r, ball.r, ball.r], color: [0.85, 0.8, 0.25], k: 1e-4, weightBand: 1e-4 }];
  renderer.setParts(currentParts, boneIndex(build.skeleton));
  // 웨이트 보기의 팔꿈치·무릎 관절 면(자세를 따라 움직임)
  renderer.setJointPlanes(jointPlanes(posedSkeleton(build.skeleton, posed), prepareParts(currentParts)));
  if (view.showSkeleton) refreshOverlaySkeletonOnly();
}

function refreshOverlaySkeletonOnly() {
  const sel = new Set<number>([view.selectedBone]);
  if (selectedPlant >= 0 && planted[selectedPlant]) {
    for (const n of plantBoneNames(planted[selectedPlant])) sel.add(build.skeleton.bones.findIndex((b) => b.name === n));
  }
  renderer.setSkeleton(overlaySkeleton(), sel, build.templateBoneCount);
}

function plantOfBone(i: number): number {
  const name = build.skeleton.bones[i]?.name;
  if (!name) return -1;
  return planted.findIndex((s) => plantBoneNames(s).includes(name));
}

function selectBone(i: number) {
  view.selectedBone = i;
  ($<HTMLSelectElement>('bone')).value = String(i);
  selectedPlant = plantOfBone(i);
  refreshOverlay();
  renderPlantEditor();
}

// ---- 본 심기 ----
function uniquePlantName(): string {
  for (let n = 1; ; n++) if (!planted.some((s) => s.name === `Plant${n}`)) return `Plant${n}`;
}

function addPlantAtHit() {
  if (!lastHit) return;
  const parent = build.skeleton.bones[lastHit.bone];
  const spec = plantFromSurface(parent, lastHit.point, lastHit.normal, uniquePlantName());
  planted = [...planted, spec];
  rebuild(true);
  selectBone(build.skeleton.bones.findIndex((b) => b.name === plantBoneNames(spec)[0]));
}

/** 고른 사슬의 끝점(월드) */
function plantTip(i: number): Vec3 | null {
  const names = plantBoneNames(planted[i]);
  const bi = build.skeleton.bones.findIndex((x) => x.name === names[names.length - 1]);
  if (bi < 0) return null;
  return posed ? posed.tail[bi] : build.skeleton.bones[bi].tail;
}

function updatePlant(i: number, patch: Partial<PlantSpec>) {
  planted = planted.map((s, j) => (j === i ? { ...s, ...patch } : s));
  const keepName = plantBoneNames(planted[i])[0];
  rebuild(true);
  const idx = build.skeleton.bones.findIndex((b) => b.name === keepName);
  view.selectedBone = idx;
  selectedPlant = i;
  ($<HTMLSelectElement>('bone')).value = String(idx);
  refreshOverlay();
}

const MOTION_LABEL: Record<MotionRule['kind'], string> = { none: '없음 (부모를 따름)', sway: '흔들림 (사슬 물리)', spin: '고정 회전' };

function renderPlantEditor() {
  const box = $<HTMLDivElement>('plantEditor');
  if (selectedPlant < 0 || !planted[selectedPlant]) { box.innerHTML = ''; return; }
  const i = selectedPlant;
  const s = planted[i];
  const hex = '#' + s.color.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('');
  const range = (key: string, label: string, min: number, max: number, step: number, value: number) =>
    `<label>${label} <output>${value.toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0)}</output><input data-k="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${value}" /></label>`;
  let motion = '';
  if (s.motion.kind === 'sway') {
    motion = range('m.stiffness', '뻣뻣함', 0, 1, 0.05, s.motion.stiffness) + range('m.damping', '감쇠', 0, 1, 0.05, s.motion.damping) + range('m.gravity', '중력 배율', 0, 2, 0.05, s.motion.gravity);
  } else if (s.motion.kind === 'spin') {
    motion = range('m.speed', '초당 바퀴', -4, 4, 0.1, s.motion.speed);
  }
  box.innerHTML = `<div class="box">
    <label>이름 <input data-k="name" type="text" value="${s.name}" /></label>
    <p class="hint">부모: ${s.parent}</p>
    ${range('segments', '마디 수', PLANT_LIMITS.segments[0], PLANT_LIMITS.segments[1], 1, s.segments)}
    ${range('length', '길이 (m)', PLANT_LIMITS.length[0], 0.9, 0.005, s.length)}
    ${range('radiusRoot', '뿌리 반지름 (m)', PLANT_LIMITS.radius[0], 0.09, 0.001, s.radiusRoot)}
    ${range('radiusTip', '끝 반지름 (m)', PLANT_LIMITS.radius[0], 0.09, 0.001, s.radiusTip)}
    ${range('droop', '처짐', 0, 0.6, 0.02, s.droop)}
    <label>색 <input data-k="color" type="color" value="${hex}" /></label>
    <label>움직임 <select data-k="motion">${(Object.keys(MOTION_LABEL) as MotionRule['kind'][]).map((k) => `<option value="${k}"${k === s.motion.kind ? ' selected' : ''}>${MOTION_LABEL[k]}</option>`).join('')}</select></label>
    ${motion}
    <button class="wide danger" data-k="delete">이 사슬 지우기</button>
  </div>`;
  box.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((el) => {
    el.addEventListener('input', () => {
      const k = el.dataset.k!;
      const val = Number(el.value);
      const out = el.parentElement!.querySelector('output');
      if (out) out.value = String(val);
      const cur = planted[i];
      if (k.startsWith('m.')) updatePlant(i, { motion: { ...cur.motion, [k.slice(2)]: val } as MotionRule });
      else updatePlant(i, { [k]: val } as Partial<PlantSpec>);
    });
  });
  box.querySelector<HTMLInputElement>('input[data-k="name"]')!.addEventListener('change', (e) => {
    const name = (e.target as HTMLInputElement).value.trim();
    // 자식 사슬이 이 사슬 본을 부모로 쓰면 부모 이름도 같이 바꿉니다.
    const oldNames = plantBoneNames(planted[i]);
    planted = planted.map((x, j) => {
      if (j === i) return { ...x, name };
      const at = oldNames.indexOf(x.parent);
      return at >= 0 ? { ...x, parent: `${name}_${at + 1}` } : x;
    });
    updatePlant(i, {});
    renderPlantEditor();
  });
  box.querySelector<HTMLInputElement>('input[data-k="color"]')!.addEventListener('input', (e) => {
    const h = (e.target as HTMLInputElement).value;
    updatePlant(i, { color: [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16) / 255) as Vec3 });
  });
  box.querySelector<HTMLSelectElement>('select[data-k="motion"]')!.addEventListener('change', (e) => {
    const kind = (e.target as HTMLSelectElement).value as MotionRule['kind'];
    const m: MotionRule = kind === 'sway' ? { kind, stiffness: 0.5, damping: 0.3, gravity: 1 } : kind === 'spin' ? { kind, speed: 1 } : { kind };
    updatePlant(i, { motion: m });
    renderPlantEditor();
  });
  box.querySelector<HTMLButtonElement>('button[data-k="delete"]')!.addEventListener('click', () => {
    // 이 사슬에 매달린 다른 사슬도 같이 지웁니다.
    const doomed = new Set<string>(plantBoneNames(planted[i]));
    const keep: PlantSpec[] = [];
    for (const x of planted) {
      if (x === planted[i] || doomed.has(x.parent)) { plantBoneNames(x).forEach((n) => doomed.add(n)); continue; }
      keep.push(x);
    }
    planted = keep;
    selectedPlant = -1;
    view.selectedBone = -1;
    rebuild(true);
    renderPlantEditor();
  });
}

/** 비교 화면은 왼쪽 패널을 피해 그립니다(캔버스 픽셀). */
function panelInset(): number {
  const r = document.getElementById('panel')!.getBoundingClientRect();
  return Math.round(Math.max(0, r.right + 8 - canvas.getBoundingClientRect().left) * (canvas.width / canvas.clientWidth));
}

let cmpTimer = 0;
function scheduleCompareRebuild() {
  clearTimeout(cmpTimer);
  $('cmpStats').innerHTML = '<dt>메시</dt><dd>만드는 중…</dd>';
  cmpTimer = window.setTimeout(() => { buildCompareMesh(); updateCompareStats(); }, 200);
}

/** 바인드 자세의 SDF에서 메시를 뽑고 정점 웨이트를 구합니다(격자 8mm). */
function buildCompareMesh() {
  const t0 = performance.now();
  const pps = prepareParts(build.parts);
  cmp.mesh = extractMesh(pps, { cell: 0.008 });
  const t1 = performance.now();
  cmp.sd = computeSkinData(cmp.mesh, prepareWeights(pps, build.skeleton.bones.map((b) => b.name), build.skeleton), helperTriples(build.skeleton));
  const t2 = performance.now();
  meshView.setMesh(cmp.mesh, cmp.sd);
  cmp.dirty = false;
  cmpBuildInfo = `${(cmp.mesh.indices.length / 3).toLocaleString()}개 · 메시 ${((t1 - t0) / 1000).toFixed(1)}s · 웨이트 ${((t2 - t1) / 1000).toFixed(1)}s`;
}
let cmpBuildInfo = '';

function updateCompareStats() {
  if (!cmp.mesh || !cmp.sd) return;
  const r = measureJoint(cmp.mesh, cmp.sd, build.skeleton, cmp.test, cmp.amount);
  const deg = (JOINT_TESTS[cmp.test].maxDeg * cmp.amount).toFixed(0);
  $('cmpStats').innerHTML =
    `<dt>삼각형</dt><dd>${cmpBuildInfo}</dd>` +
    `<dt>${JOINT_TESTS[cmp.test].label} ${deg}°</dt><dd></dd>` +
    `<dt>LBS 부피 변화</dt><dd>${(r.lbs.ratio * 100).toFixed(1)}%</dd>` +
    `<dt>DQS 부피 변화</dt><dd>${(r.dqs.ratio * 100).toFixed(1)}%</dd>`;
}

function focusCompareCamera() {
  const b = build.skeleton.bones.find((x) => x.name === JOINT_TESTS[cmp.test].bone)!;
  const k = Math.max(0.7, bodyHeight() / 1.75);
  cam.target = [...b.head];
  if (cmp.test === 'elbow') { cam.yaw = 0; cam.pitch = 1.15; cam.distance = 1.1 * k; }
  else if (cmp.test === 'knee') { cam.yaw = Math.PI / 2; cam.pitch = 0.1; cam.distance = 1.3 * k; }
  else { cam.yaw = 0; cam.pitch = 0.1; cam.distance = 1.3 * k; cam.target = [b.head[0] - 0.14, b.head[1] - 0.2, 0]; }
  autoSpin = false;
}

function setCompare(on: boolean) {
  cmp.on = on;
  ($<HTMLSelectElement>('cmpTest')).value = cmp.test;
  $('cmpToggle').textContent = on ? '비교 화면 끄기' : '메시를 뽑아 비교 화면 켜기';
  $('cmpLabels').hidden = !on;
  if (on) {
    if (cmp.dirty) buildCompareMesh();
    updateCompareStats();
    focusCompareCamera();
  } else {
    cam.target = [0, bodyHeight() * 0.54, 0];
    cam.distance = 3.2;
  }
}

/** 로우폴리 미리보기 메시를 다시 만듭니다. 부품별 방식은 바로, 한 덩어리 방식은 워커에서(슬라이더를 멈춘 뒤 0.4초) 만듭니다. */
function rebuildLowpoly() {
  clearTimeout(lp.timer);
  lp.worker?.terminate();
  lp.worker = null;
  if (surfaceStyle === 'lowpolyPieces') {
    const t0 = performance.now();
    const pc = buildPieces(build.parts, build.skeleton.bones.map((b) => b.name));
    meshView.setMesh(pc.flat.mesh, pc.skin, pc.flat.colors);
    lp.ready = true;
    lp.triangles = pc.flat.mesh.indices.length / 3;
    lp.verts = pc.flat.mesh.positions.length / 3;
    lp.info = `${(performance.now() - t0).toFixed(0)}ms`;
    updateStyleStats();
    return;
  }
  lp.ready = false;
  lp.info = '만드는 중…';
  updateStyleStats();
  const job = ++lp.job;
  lp.timer = window.setTimeout(() => {
    const w = new Worker(new URL('./lowpolyWorker.ts', import.meta.url), { type: 'module' });
    lp.worker = w;
    w.onmessage = (e) => {
      const d = e.data;
      w.terminate();
      if (lp.worker === w) lp.worker = null;
      if (d.id !== lp.job || surfaceStyle === 'clay') return;
      if (!d.ok) { lp.info = `실패: ${d.error}`; updateStyleStats(); return; }
      meshView.setMesh({ positions: d.positions, normals: d.normals, indices: d.indices }, { joints: d.joints, weights: d.weights }, d.colors);
      lp.ready = true;
      lp.triangles = d.indices.length / 3;
      lp.verts = d.positions.length / 3;
      lp.info = `${Math.round(d.rawTriangles).toLocaleString()}개에서 줄임 · ${d.seconds.toFixed(1)}s`;
      updateStyleStats();
    };
    w.postMessage({ id: job, template, params: { ...params }, planted, parts: partEdits, colors: bodyColors, style: surfaceStyle, helpers: useHelpers, ...srcMsg() });
  }, 400);
}

function updateStyleStats() {
  updateSubTitle();
  $('styleStats').innerHTML = surfaceStyle === 'clay' ? '' :
    `<dt>삼각형</dt><dd>${lp.ready ? lp.triangles.toLocaleString() : '—'}</dd><dt>정점</dt><dd>${lp.ready ? lp.verts.toLocaleString() : '—'}</dd><dt>메시</dt><dd>${lp.info}</dd>`;
}

function refreshGenUi() {
  $('genStyleBtn').hidden = !(genSource && genSource.template === template);
  $('genDownload').hidden = !genSource;
  $('genOpts').hidden = template === 'humanoid';
}

/** 생성 GLB를 가져와 원본 메시를 만들고, 지금 틀의 뼈대를 맞춘 뒤 생성 메시 스타일로 바꿉니다. */
function importGenerated(file: File) {
  const btn = $<HTMLButtonElement>('genImport');
  btn.disabled = true;
  btn.textContent = '가져오는 중… (다시 뽑기 → 뼈대 맞추기)';
  $('genStats').innerHTML = '';
  const name = currentDesign().name;
  const tplAt = template;
  const sizeCm = Number(($('genSize') as HTMLInputElement).value);
  const fv = ($('genFacing') as HTMLSelectElement).value;
  file.arrayBuffer().then((buf) => {
    const w = new Worker(new URL('./importWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const d = e.data;
      w.terminate();
      btn.disabled = false;
      btn.textContent = '생성 GLB 가져오기 (지금 틀로 리깅)';
      if (!d.ok) { $('genStats').innerHTML = `<dt>실패</dt><dd class="bad">${d.error}</dd>`; toast('가져오기 실패: ' + d.error, 'bad'); return; }
      if (template !== tplAt) setTemplate(tplAt);
      genSource = { bytes: d.source, file: `${name}_source.glb`, hash: d.hash, foldFingers: tplAt === 'humanoid', template: tplAt };
      params = { ...d.params };
      syncParamUi();
      refreshGenUi();
      rebuild();
      frameCamera();
      setSurfaceStyle('generated');
      commitVersion(`가져오기: ${file.name}`);
      toast(`${file.name}을 ${templateOf(tplAt).label} 틀로 리깅했습니다`, 'ok');
      $('genStats').innerHTML =
        `<dt>원본</dt><dd>${Math.round(d.stats.inTriangles).toLocaleString()} 삼각형 · 텍스처 ${d.stats.texture}</dd>` +
        `<dt>다시 뽑음</dt><dd>${Math.round(d.stats.triangles).toLocaleString()} · ${d.stats.components}덩어리 · ${d.stats.volumeL.toFixed(0)}L</dd>` +
        (d.report as string[]).map((x, i) => `<dt>${i ? '' : '맞춤'}</dt><dd>${x}</dd>`).join('') +
        `<dt>걸린 시간</dt><dd>${d.seconds.toFixed(1)} s</dd>`;
    };
    w.postMessage({ bytes: new Uint8Array(buf), fileName: file.name, name, template: tplAt, base: { ...params }, colors: bodyColors, size: sizeCm > 0 ? sizeCm / 100 : undefined, facing: fv === 'auto' ? 'auto' : Number(fv) });
  });
}

function setSurfaceStyle(st: Style) {
  if (st === 'generated' && !genSource) st = 'clay';
  surfaceStyle = st;
  scheduleSnapshot('표면 스타일');
  document.querySelectorAll<HTMLButtonElement>('#styleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.style === st));
  if (st === 'clay') { lp.worker?.terminate(); lp.worker = null; lp.ready = false; updateStyleStats(); }
  else rebuildLowpoly();
}

/** 지금 설계·스타일의 GLB 메시(웨이트·정점색 포함)를 워커에서 만듭니다. 클레이도 됩니다. */
function exportMesh(st: Style): Promise<{ mesh: Mesh; skin: SkinData; colors: Float32Array }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./lowpolyWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const d = e.data;
      w.terminate();
      if (!d.ok) return reject(new Error(d.error));
      resolve({ mesh: { positions: d.positions, normals: d.normals, indices: d.indices }, skin: { joints: d.joints, weights: d.weights }, colors: d.colors });
    };
    w.postMessage({ id: 0, template, params: { ...params }, planted, parts: partEdits, colors: bodyColors, style: st, helpers: useHelpers, ...srcMsg() });
  });
}

/** 스프라이트 시트(PNG)와 칸 정보(JSON)를 만듭니다. GLB와 같은 메시·클립을 정사영으로 그립니다. */
async function makeSprites(opt: SpriteOptions = DEFAULT_SPRITE_OPTIONS): Promise<{ canvas: HTMLCanvasElement; meta: SpriteMeta; seconds: number }> {
  const t0 = performance.now();
  const m = await exportMesh(surfaceStyle);
  const tpl = tplNow();
  const sk = build.skeleton;
  const r = renderSpriteSheet(renderer.gl, meshView, { name: currentDesign().name, style: surfaceStyle, skeleton: sk, animator: () => tpl.animator(sk, params, planted), clips: tpl.clips(params), ...m }, opt);
  // 미리보기 메시를 되돌립니다.
  if (surfaceStyle !== 'clay') rebuildLowpoly();
  cmp.dirty = true;
  if (cmp.on) buildCompareMesh();
  return { ...r, seconds: (performance.now() - t0) / 1000 };
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function runSprites() {
  const btn = $<HTMLButtonElement>('spriteBtn');
  btn.disabled = true;
  btn.textContent = '그리는 중… (메시 → 방향 8 × 프레임)';
  try {
    const r = await makeSprites();
    const name = currentDesign().name;
    const png = await new Promise<Blob>((res) => r.canvas.toBlob((b) => res(b!), 'image/png'));
    download(png, `${name}_sprites.png`);
    download(new Blob([JSON.stringify(r.meta, null, 2) + '\n'], { type: 'application/json' }), `${name}_sprites.json`);
    $('spriteStats').innerHTML = `<dt>시트</dt><dd>${r.meta.image.width}×${r.meta.image.height}</dd><dt>칸</dt><dd>${r.meta.cell}px · ${r.meta.rows.length}줄</dd><dt>걸린 시간</dt><dd>${r.seconds.toFixed(1)} s</dd>`;
  } catch (e) {
    $('spriteStats').innerHTML = `<dt>실패</dt><dd class="bad">${String(e)}</dd>`;
  }
  btn.disabled = false;
  btn.textContent = '스프라이트 시트 (PNG + JSON)';
}

function runExport() {
  const btn = $<HTMLButtonElement>('exportBtn');
  btn.disabled = true;
  btn.textContent = '내보내는 중… (메시 → 면 줄이기 → 웨이트 → 클립)';
  const worker = new Worker(new URL('./exportWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const d = e.data;
    btn.disabled = false;
    btn.textContent = 'GLB 내보내기';
    worker.terminate();
    if (!d.ok) { $('exportStats').innerHTML = `<dt>실패</dt><dd>${d.error}</dd>`; toast('내보내지 못했습니다', 'bad'); return; }
    toast(`GLB ${d.files.length}개를 내려받았습니다`, 'ok');
    for (const f of d.files as { name: string; bytes: Uint8Array }[]) {
      const url = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: 'model/gltf-binary' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    $('exportStats').innerHTML =
      `<dt>삼각형</dt><dd>${Math.round(d.rawTriangles).toLocaleString()} → ${Math.round(d.triangles).toLocaleString()}</dd>` +
      `<dt>덩어리</dt><dd>${d.components}</dd>` +
      `<dt>부피</dt><dd>${d.volumeL.toFixed(1)} L</dd>` +
      `<dt>걸린 시간</dt><dd>${d.seconds.toFixed(1)} s</dd>`;
  };
  worker.postMessage({ template, params: { ...params }, planted, parts: partEdits, name: currentDesign().name, colors: bodyColors, style: surfaceStyle, ...srcMsg() });
}

const paramInputs = new Map<string, { input: HTMLInputElement; out: HTMLOutputElement }>();
const paramDefs = new Map<string, ParamDef>();
function formatParam(unit: ParamDef['unit'], v: number): string {
  if (unit === 'm') return `${(v * 100).toFixed(1)}cm`;
  if (unit === 'count' || unit === 'flag') return String(Math.round(v));
  if (unit === 'deg') return `${v.toFixed(1)}°`;
  return v.toFixed(2);
}
/** 슬라이더 위치와 숫자를 지금 매개변수에 맞춥니다(키는 부위 길이의 합). */
function syncParamUi() {
  for (const [key, { input, out }] of paramInputs) {
    const v = key === 'height' ? bodyHeight() : params[key];
    input.value = String(v);
    out.value = formatParam(paramDefs.get(key)?.unit ?? 'm', v);
  }
}

// ---- 설계 JSON 저장·불러오기·검사 ----
function currentDesign(): Design {
  const d = defaultDesign(($('designName').value || 'Character').replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]/, 'C'), template);
  d.body = { ...params };
  d.plants = planted.map((p) => ({ ...p }));
  d.parts = partEdits.map((e) => ({ ...e }));
  d.motions = motions.map((m) => cloneMotion(m));
  d.helpers = template === 'humanoid' && useHelpers;
  d.style = surfaceStyle === 'generated' && !genSource ? 'clay' : surfaceStyle;
  if (d.style === 'generated' && genSource) d.source = { file: genSource.file, hash: genSource.hash, foldFingers: genSource.foldFingers };
  d.palette = Object.fromEntries(Object.entries(bodyColors).map(([k, v]) => [k, rgbToHex(v)]));
  return d;
}

function applyDesign(d: Design) {
  const changed = template !== d.template;
  template = d.template;
  params = { ...d.body };
  planted = d.plants.map((p) => ({ ...p }));
  partEdits = d.parts.map((e) => ({ ...e }));
  motions = d.motions.map((m) => cloneMotion(m));
  useHelpers = d.template === 'humanoid' ? d.helpers : false;
  ($('helpers') as HTMLInputElement).checked = useHelpers;
  bodyColors = Object.fromEntries(Object.entries(d.palette).map(([k, v]) => [k, hexToRgb(v)]));
  ($<HTMLSelectElement>('template')).value = template;
  if (changed) { motionMode = 'still'; buildParamUi(); buildColorUi(); }
  $('designName').value = d.name;
  surfaceStyle = d.style;
  document.querySelectorAll<HTMLButtonElement>('#styleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.style === d.style));
  if (d.style === 'clay') { lp.ready = false; updateStyleStats(); }
  selectedPlant = -1;
  view.selectedBone = -1;
  syncParamUi();
  syncColorUi();
  rebuild();
  if (changed) frameCamera();
  renderPlantEditor();
}

// ---------- 버전 기록(되돌리기·다시 하기) ----------
// 설계가 바뀔 때마다 직렬화한 설계를 쌓습니다. 슬라이더처럼 잇달아 바뀌면 0.7초 멈춘 뒤 한 번만 쌓습니다.
const HISTORY_MAX = 60;
const history: { label: string; json: string; at: number }[] = [];
let historyAt = -1;
let historyQuiet = false;
let snapTimer = 0;
let snapLabel = '직접 고침';

/** 지금 설계를 버전으로 쌓습니다. 앞 버전과 같으면 쌓지 않습니다. */
function commitVersion(label: string) {
  clearTimeout(snapTimer);
  const json = serializeDesign(currentDesign());
  if (history[historyAt]?.json === json) return;
  history.splice(historyAt + 1);
  history.push({ label, json, at: Date.now() });
  if (history.length > HISTORY_MAX) history.shift();
  historyAt = history.length - 1;
  renderHistory();
}
/** 직접 고친 것(슬라이더·색·심은 사슬·스타일)을 잠깐 뒤 한 버전으로 쌓습니다. */
function scheduleSnapshot(label = '직접 고침') {
  if (historyQuiet || historyAt < 0) return;
  snapLabel = label;
  clearTimeout(snapTimer);
  snapTimer = window.setTimeout(() => commitVersion(snapLabel), 700);
}
function gotoVersion(i: number) {
  if (i < 0 || i >= history.length || i === historyAt) return;
  clearTimeout(snapTimer);
  const p = parseDesign(history[i].json);
  if (!p.design) return;
  historyQuiet = true;
  applyDesign(p.design);
  historyQuiet = false;
  historyAt = i;
  renderHistory();
  toast(`${i + 1}번 버전 · ${history[i].label}`);
}
function renderHistory() {
  const box = document.getElementById('history');
  if (box) {
    box.innerHTML = '';
    history.forEach((h, i) => {
      const b = document.createElement('button');
      b.className = 'ver' + (i === historyAt ? ' on' : '') + (i > historyAt ? ' future' : '');
      b.title = `${h.label} · ${new Date(h.at).toLocaleTimeString()}`;
      b.innerHTML = `<b>${i + 1}</b><span>${escHtml(h.label)}</span>`;
      b.addEventListener('click', () => gotoVersion(i));
      box.appendChild(b);
    });
    box.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  ($('undoBtn') as unknown as HTMLButtonElement).disabled = historyAt <= 0;
  ($('redoBtn') as unknown as HTMLButtonElement).disabled = historyAt >= history.length - 1;
  const n = document.getElementById('historyCount');
  if (n) n.textContent = history.length ? `${historyAt + 1} / ${history.length}` : '';
}

/** 색 고르기: 틀의 palette 키마다 하나 */
function buildColorUi() {
  const box = $<HTMLDivElement>('colors');
  box.innerHTML = '';
  for (const c of templateOf(template).palette) {
    const el = document.createElement('label');
    el.innerHTML = `${c.label} <input type="color" data-key="${c.key}" />`;
    const input = el.querySelector('input')!;
    input.addEventListener('input', () => { bodyColors = { ...bodyColors, [c.key]: hexToRgb(input.value) }; rebuild(true); });
    box.appendChild(el);
  }
  syncColorUi();
}
function syncColorUi() {
  for (const input of document.querySelectorAll<HTMLInputElement>('#colors input[type=color]')) {
    const v = bodyColors[input.dataset.key!];
    if (v) input.value = rgbToHex(v);
  }
}

/** 틀을 바꿉니다: 매개변수·색은 틀의 기본값으로, 심은 본은 비웁니다(부모 본 이름이 틀마다 달라서). */
function setTemplate(t: TemplateId) {
  if (cmp.on) setCompare(false);
  template = t;
  params = defaultParams(templateOf(t));
  bodyColors = Object.fromEntries(Object.entries(defaultPalette(t)).map(([k, v]) => [k, hexToRgb(v)]));
  planted = [];
  partEdits = [];
  motions = [];
  if (surfaceStyle === 'generated' && genSource?.template !== t) surfaceStyle = 'clay';
  selectedPlant = -1;
  view.selectedBone = -1;
  motionMode = 'still';
  useHelpers = t === 'humanoid';
  ($('helpers') as HTMLInputElement).checked = useHelpers;
  buildParamUi();
  buildColorUi();
  rebuild();
  frameCamera();
  renderPlantEditor();
}

/** 움직임 버튼을 틀에 맞춥니다(사슬 틀은 세우기에 따라 바뀜). */
let motionKey = '';
function refreshMotionButtons() {
  const modes = tplNow().modes(params);
  const key = template + modes.map((m) => m.mode).join(',');
  const humanoid = template === 'humanoid';
  $('armsRow').hidden = !humanoid;
  refreshGenUi();
  $('cmpSection').hidden = !humanoid;
  updateSubTitle();
  if (key === motionKey) return;
  motionKey = key;
  if (!modes.some((m) => m.mode === motionMode)) motionMode = 'still';
  const box = $<HTMLDivElement>('motion');
  box.innerHTML = '';
  for (const m of modes) {
    const b = document.createElement('button');
    b.dataset.m = m.mode;
    b.textContent = m.label;
    b.classList.toggle('on', m.mode === motionMode);
    b.addEventListener('click', () => { motionMode = m.mode; box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); });
    box.appendChild(b);
  }
}
function updateSubTitle() { const st = document.getElementById('subTitle'); if (st) st.textContent = `${templateOf(template).label} · ${STYLE_LABEL[surfaceStyle]}`; }

function bindDesignUi() {
  buildColorUi();
  $('designSave').addEventListener('click', () => {
    const d = currentDesign();
    const url = URL.createObjectURL(new Blob([serializeDesign(d)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${d.name}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  $('designLoad').addEventListener('click', () => $('designFile').click());
  $('designFile').addEventListener('change', async () => {
    const files = [...(($('designFile') as HTMLInputElement).files ?? [])];
    const f = files.find((x) => x.name.toLowerCase().endsWith('.json'));
    if (!f) return;
    const p = parseDesign(await f.text());
    const glb = files.find((x) => x.name.toLowerCase().endsWith('.glb'));
    if (p.design?.style === 'generated') {
      const bytes = glb ? new Uint8Array(await glb.arrayBuffer()) : null;
      if (!bytes || createHashLike(bytes) !== p.design.source!.hash) {
        $('checkStats').innerHTML = `<dt>불러오기 실패</dt><dd class="bad">생성 메시 설계입니다. 원본 메시 ${p.design.source!.file.split('/').pop()}도 함께 고르세요${bytes ? '(고른 GLB의 해시가 다릅니다)' : ''}.</dd>`;
        ($('designFile') as HTMLInputElement).value = '';
        return;
      }
      genSource = { bytes, file: p.design.source!.file, hash: p.design.source!.hash, foldFingers: p.design.source!.foldFingers, template: p.design.template };
      refreshGenUi();
    }
    if (!p.design) { $('checkStats').innerHTML = `<dt>불러오기 실패</dt><dd class="bad">${p.errors.join(' ')}</dd>`; return; }
    applyDesign(p.design);
    commitVersion(`불러오기: ${p.design.name}`);
    $('checkStats').innerHTML = `<dt>불러옴</dt><dd>${p.design.name}</dd>`;
    ($('designFile') as HTMLInputElement).value = '';
  });
  $('designCheck').addEventListener('click', () => {
    const btn = $<HTMLButtonElement>('designCheck');
    btn.disabled = true;
    $('checkStats').innerHTML = '<dt>검사</dt><dd>하는 중…</dd>';
    const worker = new Worker(new URL('./checkWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      btn.disabled = false;
      worker.terminate();
      const r = e.data;
      if (!r.ok) { $('checkStats').innerHTML = `<dt>오류</dt><dd class="bad">${r.error}</dd>`; return; }
      $('checkStats').innerHTML = (r.items as { name: string; ok: boolean; detail: string }[]).map((x) =>
        `<dt>${x.name}</dt><dd class="${x.ok ? '' : 'bad'}" title="${x.detail.replace(/"/g, "'")}">${x.ok ? '통과' : '반려'}</dd>`).join('') +
        `<dt><b>${r.passed ? '통과' : '반려'}</b></dt><dd>${r.seconds.toFixed(1)}s</dd>` +
        (r.passed ? '' : `<dt></dt><dd class="bad" style="text-align:left">${(r.reasons as string[]).join('<br>')}</dd>`);
    };
    worker.postMessage({ design: JSON.parse(serializeDesign(currentDesign())), level: 'fast', ...(genSource && surfaceStyle === 'generated' ? { sourceBytes: genSource.bytes } : {}) });
  });
}

// 참고 그림(프롬프트로 만들기): 브라우저에서 1024px 안으로 줄여 base64로 들고 있습니다.
const refImages: { mime: string; base64: string; url: string; name: string }[] = [];
async function addRefImage(file: File) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return;
  if (refImages.length >= 3) { $('promptStats').innerHTML = '<dt>참고 그림</dt><dd class="bad">3장까지 넣을 수 있습니다.</dd>'; return; }
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const url = c.toDataURL(mime, 0.9);
  refImages.push({ mime, base64: url.split(',')[1], url, name: file.name || '붙여 넣은 그림' });
  renderRefThumbs();
}
function renderRefThumbs() {
  const box = $<HTMLDivElement>('refThumbs');
  box.innerHTML = '';
  refImages.forEach((im, i) => {
    const el = document.createElement('div');
    el.className = 'ref-thumb';
    el.title = im.name;
    el.innerHTML = `<img src="${im.url}" alt="참고 그림 ${i + 1}" /><button title="빼기">×</button>`;
    el.querySelector('button')!.addEventListener('click', () => { refImages.splice(i, 1); renderRefThumbs(); });
    box.appendChild(el);
  });
  renderRefFloat();
}

/** 3D 화면 오른쪽 위에 참고 그림을 띄워 결과와 나란히 봅니다. 그림을 누르면 다음 그림으로 넘어갑니다. */
let refFloatAt = 0;
let refFloatOn = true;
function renderRefFloat() {
  const card = $<HTMLDivElement>('refFloat');
  const btn = $<HTMLButtonElement>('refFloatBtn');
  btn.hidden = refImages.length === 0;
  btn.classList.toggle('on', refFloatOn);
  if (!refImages.length || !refFloatOn) { card.hidden = true; return; }
  refFloatAt %= refImages.length;
  card.hidden = false;
  card.querySelector('img')!.src = refImages[refFloatAt].url;
  card.querySelector('.count')!.textContent = refImages.length > 1 ? `${refFloatAt + 1} / ${refImages.length}` : '참고 그림';
}

/** 다시 보고 고치기용: 지금 설계를 가만히 선 자세로 위·옆·3/4·정면에서 그리고, 설계에 적은 동작마다 옆 모습 두 장면을 더해 512px JPEG로 돌려줍니다(뼈대 표시 없이).
 *  로우폴리 표면이면 내보낼 메시 그대로(면·줄무늬 색이 보이게), 아니면 클레이 레이마칭으로 그립니다. */
async function captureViews(): Promise<{ label: string; image: { mime: 'image/jpeg'; base64: string } }[]> {
  if (surfaceStyle !== 'clay') for (let i = 0; i < 600 && !lp.ready; i++) await new Promise((r) => setTimeout(r, 100));
  const useMesh = surfaceStyle !== 'clay' && lp.ready;
  const saved = { yaw: cam.yaw, pitch: cam.pitch, distance: cam.distance, target: [...cam.target] as Vec3 };
  const keep = { motionMode, animTime, skel: view.showSkeleton, mode: view.mode, scale: renderer.renderScale };
  motionMode = 'still'; animTime = 0; view.showSkeleton = false; view.mode = 'surface'; renderer.renderScale = 1;
  applyPose();
  frameCamera();
  const views = [
    { label: '위에서 내려다본 모습, 머리(+Z) 쪽이 그림 위', yaw: Math.PI, pitch: 1.45, zoom: 1.2 },
    { label: '왼쪽 옆(+X 쪽)에서 본 모습, 머리(+Z) 쪽이 그림 왼쪽', yaw: Math.PI / 2, pitch: 0.05, zoom: 1 },
    { label: '앞 왼쪽에서 조금 위로 비스듬히 본 3/4 모습', yaw: 0.7, pitch: 0.35, zoom: 1 },
    { label: '정면(+Z 쪽)에서 본 모습, 생물의 왼쪽(+X)이 그림 오른쪽', yaw: 0, pitch: 0.1, zoom: 1 },
  ];
  const dist = cam.distance;
  const out: Awaited<ReturnType<typeof captureViews>> = [];
  if (useMesh) { renderer.resize(); meshView.setPose(posed!.skin); }
  const c2 = document.createElement('canvas');
  c2.width = c2.height = 512;
  const ctx = c2.getContext('2d')!;
  for (const v of views) {
    cam.yaw = v.yaw; cam.pitch = v.pitch; cam.distance = dist * v.zoom;
    if (useMesh) meshView.renderSingle(cam, canvas.width, canvas.height, -1);
    else renderer.render(cam, style, view);
    const s = Math.min(canvas.width, canvas.height);
    ctx.drawImage(canvas, (canvas.width - s) / 2, (canvas.height - s) / 2, s, s, 0, 0, 512, 512);
    out.push({ label: v.label, image: { mime: 'image/jpeg', base64: c2.toDataURL('image/jpeg', 0.88).split(',')[1] } });
  }
  // 설계에 적은 동작마다(4개까지) 왼쪽 옆에서 1/4·3/4 주기 두 장면을 한 그림에 나란히 그립니다. 고치는 쪽이 동작 자세도 보게 합니다.
  const clips = tplNow().clips(params);
  const own = currentDesign().motions.map((m) => clips.find((c) => c.name === m.name)).filter((c): c is NonNullable<typeof c> => !!c).slice(0, 4);
  for (const c of own) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 512, 512);
    [0.25, 0.75].forEach((f, k) => {
      motionMode = c.mode;
      animTime = 4 + c.period * f;
      applyPose();
      if (useMesh) meshView.setPose(posed!.skin);
      cam.yaw = Math.PI / 2; cam.pitch = 0.05; cam.distance = dist * 0.85;
      if (useMesh) meshView.renderSingle(cam, canvas.width, canvas.height, -1);
      else renderer.render(cam, style, view);
      const s = Math.min(canvas.width, canvas.height);
      ctx.drawImage(canvas, (canvas.width - s) / 2, (canvas.height - s) / 2, s, s, k * 256, 128, 256, 256);
    });
    out.push({ label: `동작 "${c.name}" 왼쪽 옆 모습(머리 +Z가 그림 왼쪽): 왼쪽 반 ${(c.period * 0.25).toFixed(2)}초, 오른쪽 반 ${(c.period * 0.75).toFixed(2)}초`, image: { mime: 'image/jpeg', base64: c2.toDataURL('image/jpeg', 0.88).split(',')[1] } });
  }
  Object.assign(cam, saved);
  motionMode = keep.motionMode; animTime = keep.animTime; view.showSkeleton = keep.skel; view.mode = keep.mode; renderer.renderScale = keep.scale;
  return out;
}

/** /api/prompt-design에 보내고 NDJSON 이벤트를 하나씩 넘깁니다. */
async function postPromptApi(body: unknown, onEvent: (e: Record<string, any>) => void) {
  const res = await fetch('/api/prompt-design', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) throw new Error(res.status === 404 ? 'npm run dev로 켠 화면에서만 됩니다.' : `요청이 실패했습니다(${res.status}).`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line));
    }
  }
}

const escHtml = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** 프롬프트로 만들기: 개발 서버의 /api/prompt-design이 로그인된 Claude Code로 설계를 쓰고 검사기로 판정합니다.
 *  "다시 보고 고치기"가 1번 이상이면, 결과를 위·옆·3/4로 그려 참고 그림과 함께 다시 보내 고치게 합니다. */
async function runPrompt() {
  const text = ($<HTMLTextAreaElement>('promptText')).value.trim();
  const out = $('promptStats');
  if (!text && !refImages.length) { toast('만들 생물을 적거나 참고 그림을 넣어 주세요', 'bad'); $('promptText').focus(); return; }
  const rounds = Number(($<HTMLSelectElement>('refineRounds')).value) || 0;
  const btn = $<HTMLButtonElement>('promptBtn');
  btn.disabled = true;
  btn.textContent = '만드는 중…';
  const t0 = performance.now();
  const log: string[] = [];
  const show = (extra = '') => { out.innerHTML = log.join('') + extra; revealLog(out); };
  const images = refImages.map((im) => ({ mime: im.mime, base64: im.base64 }));
  const apply = (designJson: string) => {
    const p = parseDesign(designJson);
    if (!p.design) throw new Error(p.errors.join(' '));
    applyDesign(p.design);
    frameCamera();
    return p.design;
  };
  let ok = false;
  try {
    await postPromptApi({ prompt: text, images }, (e) => {
      if (e.type === 'attempt') show(`<dt>${e.n}번째 초안</dt><dd>쓰는 중…</dd>`);
      else if (e.type === 'rejected') { log.push(`<dt>${e.n}번째 초안</dt><dd class="bad" title="${escHtml((e.reasons as string[]).join(' '))}">반려: ${escHtml((e.reasons as string[])[0].slice(0, 60))}…</dd>`); show(); }
      else if (e.type === 'error') { log.push(`<dt>실패</dt><dd class="bad">${escHtml(e.message)}</dd>`); show(); }
      else if (e.type === 'done') {
        const d = apply(e.designJson);
        commitVersion('설명대로 만들기');
        ok = true;
        log.push(`<dt>완성</dt><dd>${d.name} · ${templateOf(d.template).label} · 초안 ${e.attempts.length}번 · ${e.seconds.toFixed(0)}초</dd>`);
        if (d.notes) log.push(`<dt>설명</dt><dd style="text-align:left">${escHtml(d.notes)}</dd>`);
        show();
      }
    });
    for (let r = 1; ok && r <= rounds; r++) {
      btn.textContent = `다시 보고 고치는 중 (${r}/${rounds})…`;
      await raf(); await raf();
      const renders = await captureViews();
      let fixed = false;
      await postPromptApi({ mode: 'refine', prompt: text, images, design: serializeDesign(currentDesign()), renders }, (e) => {
        if (e.type === 'attempt') show(`<dt>고치기 ${r}</dt><dd>${e.n > 1 ? `${e.n}번째 ` : ''}그림을 견주는 중…</dd>`);
        else if (e.type === 'rejected') { log.push(`<dt>고치기 ${r}</dt><dd class="bad" title="${escHtml((e.reasons as string[]).join(' '))}">반려: ${escHtml((e.reasons as string[])[0].slice(0, 60))}…</dd>`); show(); }
        else if (e.type === 'error') { log.push(`<dt>고치기 ${r}</dt><dd class="bad">${escHtml(e.message)}</dd>`); show(); }
        else if (e.type === 'done') {
          apply(e.designJson);
          commitVersion(`다시 보고 고치기 ${r}`);
          fixed = true;
          const diffs = (e.diffs as string[] | undefined) ?? [];
          log.push(`<dt>고치기 ${r}</dt><dd style="text-align:left">${e.seconds.toFixed(0)}초${diffs.length ? ' · 고친 곳:<br>' + diffs.map((x) => '· ' + escHtml(x)).join('<br>') : ''}</dd>`);
          show();
        }
      });
      if (!fixed) break;
    }
    if (ok && rounds > 0) { log.push(`<dt>모두</dt><dd>${((performance.now() - t0) / 1000).toFixed(0)}초</dd>`); show(); }
  } catch (err) {
    log.push(`<dt>실패</dt><dd class="bad">${escHtml(err instanceof Error ? err.message : String(err))}</dd>`);
    show();
  }
  btn.disabled = false;
  btn.textContent = '설명대로 만들기';
  toast(ok ? `만들었습니다 · ${((performance.now() - t0) / 1000).toFixed(0)}초` : '만들지 못했습니다. 진행 기록을 보세요.', ok ? 'ok' : 'bad');
}

/** 진행 기록을 화면에 보이게 하고 맨 아래(새 줄)로 내립니다. */
function revealLog(out: HTMLElement) {
  out.scrollTop = out.scrollHeight;
  out.closest('.card')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** 고칠 점대로 고치기: 지금 화면의 설계를 그린 그림과 함께 보내, 사용자가 결과를 보고 적은 고칠 점을 먼저 반영하게 합니다.
 *  설명 칸·참고 그림이 있으면 함께 보내 요청 밖의 곳을 견주는 기준으로 씁니다. 어떤 설계에도 씁니다. */
async function runFix() {
  const request = ($<HTMLTextAreaElement>('fixText')).value.trim();
  const text = ($<HTMLTextAreaElement>('promptText')).value.trim();
  const out = $('promptStats');
  if (!request) { toast('고칠 점을 적어 주세요', 'bad'); $('fixText').focus(); return; }
  const btn = $<HTMLButtonElement>('fixBtn');
  btn.disabled = true;
  btn.classList.add('busy');
  btn.textContent = '고치는 중…';
  let fixedOk = false;
  const log: string[] = [`<dt>고칠 점</dt><dd style="text-align:left">${escHtml(request)}</dd>`];
  const show = (extra = '') => { out.innerHTML = log.join('') + extra; revealLog(out); };
  show();
  try {
    await raf(); await raf();
    const renders = await captureViews();
    const images = refImages.map((im) => ({ mime: im.mime, base64: im.base64 }));
    await postPromptApi({ mode: 'refine', prompt: text, request, images, design: serializeDesign(currentDesign()), renders }, (e) => {
      if (e.type === 'attempt') show(`<dt>고치기</dt><dd>${e.n > 1 ? `${e.n}번째 ` : ''}쓰는 중…</dd>`);
      else if (e.type === 'rejected') { log.push(`<dt>고치기</dt><dd class="bad" title="${escHtml((e.reasons as string[]).join(' '))}">반려: ${escHtml((e.reasons as string[])[0].slice(0, 60))}…</dd>`); show(); }
      else if (e.type === 'error') { log.push(`<dt>고치기</dt><dd class="bad">${escHtml(e.message)}</dd>`); show(); }
      else if (e.type === 'done') {
        const p = parseDesign(e.designJson);
        if (!p.design) throw new Error(p.errors.join(' '));
        applyDesign(p.design);
        frameCamera();
        commitVersion(`고침: ${request.length > 24 ? request.slice(0, 24) + '…' : request}`);
        const diffs = (e.diffs as string[] | undefined) ?? [];
        fixedOk = true;
        log.push(`<dt>고침</dt><dd style="text-align:left">${e.seconds.toFixed(0)}초${diffs.length ? ' · 고친 곳:<br>' + diffs.map((x) => '· ' + escHtml(x)).join('<br>') : ''}</dd>`);
        show();
      }
    });
  } catch (err) {
    log.push(`<dt>실패</dt><dd class="bad">${escHtml(err instanceof Error ? err.message : String(err))}</dd>`);
    show();
  }
  btn.disabled = false;
  btn.classList.remove('busy');
  btn.textContent = '고칠 점대로 고치기';
  toast(fixedOk ? '고쳤습니다' : '고치지 못했습니다. 앞 설계를 그대로 둡니다.', fixedOk ? 'ok' : 'bad');
}

/** 매개변수 슬라이더. 사람형은 키(부위 길이의 합) + 부위별 길이 + 폭·굵기 + 손가락, 비사람형은 틀의 매개변수 목록. 길이는 cm로 보여 줍니다. */
function buildParamUi() {
  const box = $<HTMLDivElement>('params');
  box.innerHTML = '';
  paramInputs.clear();
  paramDefs.clear();
  for (const d of templateOf(template).params) paramDefs.set(d.key, d);
  const mkRange = (label: string, key: string, min: number, max: number, step: number, onInput: (v: number) => void, into: HTMLElement = box) => {
    const el = document.createElement('label');
    el.innerHTML = `${label} <output></output><input type="range" min="${min}" max="${max}" step="${step}" />`;
    const input = el.querySelector('input')!;
    input.addEventListener('input', () => onInput(Number(input.value)));
    into.appendChild(el);
    paramInputs.set(key, { input, out: el.querySelector('output')! });
  };
  if (template === 'humanoid') {
    mkRange('<b>키</b>', 'height', HEIGHT_RANGE[0], HEIGHT_RANGE[1], 0.005, (v) => {
      // 네 부위를 지금 비율 그대로 늘리거나 줄입니다. 굵기는 그대로입니다.
      params = { ...(withHeight(hp(), v) as unknown as Params) };
      syncParamUi();
      rebuild();
    });
    for (const [title, keys] of PARAM_GROUPS) {
      const h = document.createElement('p');
      h.className = 'hint';
      h.textContent = title;
      box.appendChild(h);
      for (const key of keys) {
        const [min, max, step] = HUMANOID_PARAM_RANGES[key];
        mkRange(PARAM_LABEL[key], key, min, max, step, (v) => { params[key] = v; syncParamUi(); rebuild(); });
      }
    }
  } else {
    // 세부 값(쌍별 등)은 접힌 칸에 둡니다.
    let detailBox: HTMLElement | null = null;
    for (const d of templateOf(template).params) {
      if (d.detail && !detailBox) {
        const det = document.createElement('details');
        det.innerHTML = '<summary>세부 값</summary>';
        box.appendChild(det);
        detailBox = det;
      }
      mkRange(d.label, d.key, d.min, d.max, d.step, (v) => {
        const next = { ...params, [d.key]: v };
        const bad = templateOf(template).validate?.(next) ?? [];
        $('plantErrors').textContent = bad.join(' ');
        if (bad.some((x) => x.includes('본이'))) { syncParamUi(); return; } // 본이 너무 많아지는 값은 받지 않습니다.
        params = next;
        syncParamUi();
        rebuild();
      }, d.detail && detailBox ? detailBox : box);
    }
  }
  syncParamUi();
}

function bindUi() {
  bindDesignUi();
  $<HTMLButtonElement>('exportBtn').addEventListener('click', runExport);
  $<HTMLButtonElement>('spriteBtn').addEventListener('click', runSprites);
  $('promptBtn').addEventListener('click', () => { void runPrompt(); });
  $('fixBtn').addEventListener('click', () => { void runFix(); });
  $('refPick').addEventListener('click', () => $('refFile').click());
  $('refFile').addEventListener('change', async () => { for (const f of [...(($('refFile') as HTMLInputElement).files ?? [])]) await addRefImage(f); ($('refFile') as HTMLInputElement).value = ''; });
  const pt = $<HTMLTextAreaElement>('promptText');
  pt.addEventListener('dragover', (e) => { e.preventDefault(); pt.classList.add('drop'); });
  pt.addEventListener('dragleave', () => pt.classList.remove('drop'));
  pt.addEventListener('drop', async (e) => { e.preventDefault(); pt.classList.remove('drop'); for (const f of [...(e.dataTransfer?.files ?? [])]) await addRefImage(f); });
  pt.addEventListener('paste', async (e) => { const fs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/')); if (fs.length) { e.preventDefault(); for (const f of fs) await addRefImage(f); } });
  $('guideBtn').addEventListener('click', () => {
    const d = currentDesign();
    const g = generationGuide({ ...d, style: 'clay' });
    const ta = $<HTMLTextAreaElement>('guideText');
    ta.hidden = false;
    ta.value = g.markdown;
    download(new Blob([g.markdown], { type: 'text/markdown' }), `${d.name}_guide.md`);
    download(new Blob([JSON.stringify({ name: g.name, template: g.template, imagePrompts: g.imagePrompts, negative: g.negative, meshSettings: g.meshSettings, notes: g.notes }, null, 2) + '\n'], { type: 'application/json' }), `${d.name}_prompt.json`);
  });
  $('genImport').addEventListener('click', () => $('genFile').click());
  $('genFile').addEventListener('change', () => { const f = ($('genFile') as HTMLInputElement).files?.[0]; if (f) importGenerated(f); ($('genFile') as HTMLInputElement).value = ''; });
  $('genDownload').addEventListener('click', () => { if (genSource) download(new Blob([genSource.bytes as BlobPart], { type: 'model/gltf-binary' }), genSource.file.split('/').pop()!); });
  for (const b of document.querySelectorAll<HTMLButtonElement>('#styleSeg button')) b.addEventListener('click', () => setSurfaceStyle(b.dataset.style as Style));
  const ts = $<HTMLSelectElement>('cmpTest');
  ts.innerHTML = (Object.keys(JOINT_TESTS) as JointTest[]).map((k) => `<option value="${k}">${JOINT_TESTS[k].label} (${JOINT_TESTS[k].maxDeg}°)</option>`).join('');
  ts.addEventListener('change', () => { cmp.test = ts.value as JointTest; if (cmp.on) { updateCompareStats(); focusCompareCamera(); } });
  $('cmpAmt').addEventListener('input', () => { cmp.amount = Number($('cmpAmt').value); $('cmpAmtOut').value = cmp.amount.toFixed(2); if (cmp.on) updateCompareStats(); });
  $('cmpAmtOut').value = cmp.amount.toFixed(2);
  $('cmpToggle').addEventListener('click', () => setCompare(!cmp.on));
  $('helpers').addEventListener('change', () => { useHelpers = $('helpers').checked; rebuild(true); if (cmp.on) { buildCompareMesh(); updateCompareStats(); } });

  const ts2 = $<HTMLSelectElement>('template');
  ts2.innerHTML = TEMPLATE_IDS.map((id) => `<option value="${id}">${TEMPLATES[id].label} — ${TEMPLATES[id].examples}</option>`).join('');
  ts2.value = template;
  ts2.addEventListener('change', () => setTemplate(ts2.value as TemplateId));
  buildParamUi();
  syncParamUi();

  refreshBoneSelect();
  const sel = $<HTMLSelectElement>('bone');
  sel.addEventListener('change', () => selectBone(Number(sel.value)));

  for (const btn of document.querySelectorAll<HTMLButtonElement>('#mode button')) {
    btn.addEventListener('click', () => {
      view.mode = btn.dataset.mode as ViewParams['mode'];
      document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b === btn));
      if (view.mode === 'weight' && view.selectedBone < 0) selectBone(Math.max(build.skeleton.bones.findIndex((b) => b.name === 'LeftUpperArm'), build.skeleton.bones.findIndex((b) => !b.helper && b.parent !== null)));
    });
  }
  $('skel').addEventListener('change', () => { view.showSkeleton = $('skel').checked; });
  $('jelly').addEventListener('input', () => { style.jelly = Number($('jelly').value); $('jellyOut').value = style.jelly.toFixed(2); });
  $('jellyOut').value = style.jelly.toFixed(2);
  $('scale').addEventListener('input', () => { renderer.renderScale = Number($('scale').value); $('scaleOut').value = renderer.renderScale.toFixed(2); });
  $('scaleOut').value = renderer.renderScale.toFixed(2);
  $<HTMLButtonElement>('plantAdd').addEventListener('click', addPlantAtHit);
  $<HTMLButtonElement>('ballBtn').addEventListener('click', dropBall);
  $('arms').addEventListener('input', () => { armsDown = Number($('arms').value); $('armsOut').value = armsDown.toFixed(2); });
  $('armsOut').value = armsDown.toFixed(2);

  // 끌기 = 돌리기(심은 사슬 끝점 위에서 시작하면 끝점 옮기기), 짧은 클릭 = 본 고르기, 휠 = 거리. 자리는 캔버스 기준(offsetX)입니다(캔버스가 패널 오른쪽에서 시작).
  let drag: { x: number; y: number; moved: number; tip: number; depth: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    let tip = -1;
    let depth = 0;
    if (selectedPlant >= 0 && view.showSkeleton) {
      const t = plantTip(selectedPlant);
      const sp = t && worldToScreen(cam, t, canvas.clientWidth, canvas.clientHeight);
      if (t && sp && Math.hypot(sp.x - e.offsetX, sp.y - e.offsetY) < 14) {
        tip = selectedPlant;
        depth = v3.dot(v3.sub(t, cameraBasis(cam).pos), cameraBasis(cam).fwd);
      }
    }
    drag = { x: e.clientX, y: e.clientY, moved: 0, tip, depth };
    autoSpin = false;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (drag && drag.moved < 4 && drag.tip < 0) pickAt(e.offsetX, e.offsetY);
    if (drag && drag.tip >= 0) renderPlantEditor();
    drag = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
    if (drag.tip >= 0) {
      // 끝점을 카메라와 마주 보는 평면(처음 깊이) 위에서 옮깁니다.
      const { ro, rd } = screenRay(cam, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight);
      const f = cameraBasis(cam).fwd;
      const t = drag.depth / Math.max(1e-6, v3.dot(rd, f));
      const s = planted[drag.tip];
      const pi = build.skeleton.bones.findIndex((b) => b.name === s.parent);
      const parent = build.skeleton.bones[pi];
      // 자세가 적용된 화면에서 끈 점을 바인드 자세 기준으로 되돌립니다.
      const tipPosed = v3.add(ro, v3.scale(rd, t));
      const tipWorld = posed ? applyXf(invertXf(posed.skin[pi]), tipPosed) : tipPosed;
      if (parent) {
        planted = planted.map((x, j) => (j === drag!.tip ? retargetTip(parent, x, tipWorld) : x));
        updatePlant(drag.tip, {});
      }
    } else {
      cam.yaw -= (e.clientX - drag.x) * 0.006;
      cam.pitch = Math.max(-0.4, Math.min(1.3, cam.pitch + (e.clientY - drag.y) * 0.006));
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
  });
  canvas.addEventListener('wheel', (e) => {
    cam.distance = Math.max(0.4, Math.min(12, cam.distance * Math.exp(e.deltaY * 0.001)));
  }, { passive: true });
}

/** 클릭한 곳까지 CPU에서 같은 SDF로 광선을 쏘고, 그 점의 웨이트가 가장 큰 본을 고릅니다. 자리와 바깥 방향도 기억합니다. */
function pickAt(x: number, y: number) {
  const { ro, rd } = screenRay(cam, x, y, canvas.clientWidth, canvas.clientHeight);
  const pps = prepareParts(currentParts);
  let t = 0;
  for (let i = 0; i < 256 && t < 30; i++) {
    const p: Vec3 = v3.add(ro, v3.scale(rd, t));
    const d = sceneDistance(pps, p);
    if (d < 0.0005) {
      const w = prepareWeights(pps, build.skeleton.bones.map((b) => b.name), build.skeleton);
      const vw = weightsAt(w, p);
      const e = 0.0005;
      const n = v3.norm([
        sceneDistance(pps, [p[0] + e, p[1], p[2]]) - sceneDistance(pps, [p[0] - e, p[1], p[2]]),
        sceneDistance(pps, [p[0], p[1] + e, p[2]]) - sceneDistance(pps, [p[0], p[1] - e, p[2]]),
        sceneDistance(pps, [p[0], p[1], p[2] + e]) - sceneDistance(pps, [p[0], p[1], p[2] - e]),
      ]);
      if (vw.bones.length) {
        // 자세가 적용된 점을 그 본의 바인드 자세 기준으로 되돌려 기억합니다(심기는 바인드 기준).
        const inv = posed ? invertXf(posed.skin[vw.bones[0]]) : null;
        lastHit = { bone: vw.bones[0], point: inv ? applyXf(inv, p) : p, normal: inv ? quatRotate(inv.q, n) : n };
        $<HTMLButtonElement>('plantAdd').disabled = false;
        $<HTMLButtonElement>('plantAdd').textContent = `${build.skeleton.bones[vw.bones[0]].name}에 본 사슬 더하기`;
        selectBone(vw.bones[0]);
      }
      return;
    }
    t += d;
  }
}

// 설계 JSON 안의 사슬 사양을 월드에서 확인할 때 씁니다(측정 훅).
export function plantRootWorld(s: PlantSpec): Vec3 | null {
  const parent = build.skeleton.bones.find((b) => b.name === s.parent);
  if (!parent) return null;
  return v3.add(parent.head, mat3MulVec(quatToMat3(parent.rotation), s.offset));
}

// ---------- 움직임 타임라인 ----------
let playing = true;
let scrubbing = false;
const clipPeriod = () => (motionMode === 'still' ? 0 : tplNow().clips(params).find((c) => c.mode === motionMode)?.period ?? 0);
function setPlaying(on: boolean) {
  playing = on;
  const b = document.getElementById('playBtn');
  if (b) { b.classList.toggle('paused', !on); b.title = on ? '멈추기 (Space)' : '재생 (Space)'; }
}
function updateTimeline() {
  const row = document.getElementById('timeline');
  if (!row) return;
  const per = clipPeriod();
  row.hidden = per <= 0;
  if (per <= 0 || scrubbing) return;
  const ph = (((animTime % per) + per) % per) / per;
  ($('scrub') as HTMLInputElement).value = ph.toFixed(3);
  $('scrubOut').textContent = `${(ph * per).toFixed(2)} / ${per.toFixed(2)}초`;
}
function bindTimeline() {
  const sc = $('scrub') as HTMLInputElement;
  $('playBtn').addEventListener('click', () => setPlaying(!playing));
  sc.addEventListener('pointerdown', () => { scrubbing = true; setPlaying(false); });
  sc.addEventListener('pointerup', () => { scrubbing = false; });
  sc.addEventListener('input', () => {
    const per = clipPeriod();
    if (per <= 0) return;
    // 물리 따라잡기가 짧게 끝나도록 4초 + 주기 안의 자리로 둡니다(고치기 그림과 같은 기준).
    animTime = 4 + Number(sc.value) * per;
    setPlaying(false);
    $('scrubOut').textContent = `${(Number(sc.value) * per).toFixed(2)} / ${per.toFixed(2)}초`;
  });
  $('undoBtn').addEventListener('click', () => gotoVersion(historyAt - 1));
  $('redoBtn').addEventListener('click', () => gotoVersion(historyAt + 1));
  $('refFloatBtn').addEventListener('click', () => { refFloatOn = !refFloatOn; renderRefFloat(); });
  $('refFloat').querySelector('img')!.addEventListener('click', () => { refFloatAt++; renderRefFloat(); });
  $('refFloat').querySelector('.close')!.addEventListener('click', () => { refFloatOn = false; renderRefFloat(); });
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t as HTMLInputElement).type?.match(/range|checkbox|button/)) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); gotoVersion(historyAt - 1); }
    else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); gotoVersion(historyAt + 1); }
    else if (k === ' ' && !e.ctrlKey && clipPeriod() > 0) { e.preventDefault(); setPlaying(!playing); }
  });
}

let fpsText = '—';
function updateStats() {
  const bones = build.skeleton.bones;
  document.getElementById('stats')!.innerHTML =
    `<dt>본</dt><dd>${bones.length} (보조 ${bones.filter((b) => b.helper).length})</dd>` +
    `<dt>부품</dt><dd>${build.parts.length}</dd>` +
    `<dt>fps</dt><dd>${fpsText}</dd>`;
}

const frameTimes: number[] = [];
let last = performance.now();
let statsAt = 0;
let autoSpin = true;
let benchRunning = false;

function frame(now: number) {
  if (benchRunning) return;
  frameTimes.push(now - last);
  last = now;
  if (frameTimes.length > 120) frameTimes.shift();
  if (autoSpin) cam.yaw += 0.003;
  const dtFrame = Math.min(0.05, frameTimes[frameTimes.length - 1] / 1000);
  if (playing) animTime += dtFrame;
  stepBall(playing ? dtFrame : 0);
  updateTimeline();
  if (cmp.on && cmp.mesh) {
    renderer.resize();
    meshView.setPose(solvePose(build.skeleton, jointTestPose(build.skeleton, cmp.test, cmp.amount)).skin);
    meshView.renderSplit(cam, canvas.width, canvas.height, cmp.highlight ? build.skeleton.bones.findIndex((b) => b.name === JOINT_TESTS[cmp.test].bone) : -1, panelInset());
  } else if (surfaceStyle !== 'clay' && lp.ready) {
    applyPose();
    renderer.resize();
    meshView.setPose(posed!.skin);
    meshView.renderSingle(cam, canvas.width, canvas.height, view.mode === 'weight' ? view.selectedBone : -1);
  } else {
    applyPose();
    renderer.render(cam, style, view);
  }
  if (now - statsAt > 500) {
    statsAt = now;
    fpsText = (1000 / (frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length)).toFixed(0);
    updateStats();
  }
  requestAnimationFrame(frame);
}

// ---- 측정용 훅: scripts/bench/*.ts가 부릅니다 ----
export interface BenchCase { parts: number; creatures: number; scale: number; seconds: number }
export interface BenchResult extends BenchCase {
  width: number; height: number; frames: number;
  frameMsMedian: number; frameMsP95: number; fpsFromFrames: number;
  gpuMsMedian: number | null; gpuMsP95: number | null; gpuSamples: number;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
};
const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
const px = new Uint8Array(4);
function renderSynced(): number {
  const gl = renderer.gl;
  const t0 = performance.now();
  renderer.render(cam, style, view);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return performance.now() - t0;
}

function applyCase(c: BenchCase) {
  renderer.renderScale = c.scale;
  view.showSkeleton = false;
  renderer.setParts(makeBenchScene(c.parts, c.creatures));
  cam.target = [0, 0.95, 0];
  cam.distance = 2.6 + c.creatures;
}

async function runCase(c: BenchCase): Promise<BenchResult> {
  applyCase(c);
  for (let i = 0; i < 30; i++) { cam.yaw += 0.003; renderSynced(); await raf(); }
  renderer.gpuSamples.length = 0;
  const times: number[] = [];
  const end = performance.now() + c.seconds * 1000;
  while (performance.now() < end) {
    cam.yaw += 0.003;
    times.push(renderSynced());
    await raf();
  }
  for (let i = 0; i < 10; i++) { renderer.render(cam, style, view); await raf(); }
  const g = renderer.gpuSamples.slice();
  const med = pct(times, 0.5);
  return {
    ...c, width: canvas.width, height: canvas.height, frames: times.length,
    frameMsMedian: med, frameMsP95: pct(times, 0.95), fpsFromFrames: 1000 / med,
    gpuMsMedian: g.length ? pct(g, 0.5) : null, gpuMsP95: g.length ? pct(g, 0.95) : null, gpuSamples: g.length,
  };
}

/** 장면 확인용: 사람형을 정해진 카메라·보기로 그립니다. */
export interface ShotCase { design?: Design; style?: Style; colors?: BodyColors; height?: number; helpers?: boolean; compare?: JointTest; compareAmount?: number; motion?: string; time?: number; armsDown?: number; planted?: PlantSpec[]; params?: Partial<HumanoidParams>; mode?: ViewParams['mode']; bone?: string; skeleton?: boolean; yaw?: number; pitch?: number; distance?: number; target?: Vec3 }

declare global {
  interface Window {
    rigsmithBench: {
      gpu: () => string;
      hasTimer: () => boolean;
      run: (cases: BenchCase[]) => Promise<BenchResult[]>;
      pose: (c: BenchCase, yaw: number) => Promise<void>;
      shot: (s: ShotCase) => Promise<void>;
      sprites: (s: { design: Design; options?: Partial<SpriteOptions>; sourceB64?: string }) => Promise<{ png: string; meta: SpriteMeta; seconds: number }>;
    };
  }
}
window.rigsmithBench = {
  gpu: () => renderer.gpuName,
  hasTimer: () => renderer.hasGpuTimer,
  run: async (cases) => {
    benchRunning = true;
    renderer.fixedSize = [1280, 720];
    await raf();
    const out: BenchResult[] = [];
    for (const c of cases) out.push(await runCase(c));
    return out;
  },
  pose: async (c, yaw) => {
    benchRunning = true;
    applyCase(c);
    cam.yaw = yaw;
    renderer.render(cam, style, view);
    await raf();
  },
  shot: async (s) => {
    benchRunning = true;
    renderer.renderScale = 1;
    if (s.design) {
      applyDesign(s.design);
    } else {
      if (template !== 'humanoid') setTemplate('humanoid');
      params = { ...DEFAULT_HUMANOID, ...(s.params ?? {}) } as unknown as Params;
      if (s.height) params = withHeight(hp(), s.height) as unknown as Params;
      syncParamUi();
      planted = s.planted ?? [];
      bodyColors = (s.colors ?? DEFAULT_COLORS) as unknown as Colors;
      useHelpers = s.helpers ?? true;
    }
    const shotStyle = s.style ?? s.design?.style;
    cmp.dirty = true;
    motionMode = s.motion ?? 'still';
    armsDown = s.armsDown ?? 0;
    animTime = s.time ?? 0;
    rebuild();
    view.mode = s.mode ?? 'surface';
    view.showSkeleton = s.skeleton ?? false;
    selectBone(s.bone ? build.skeleton.bones.findIndex((b) => b.name === s.bone) : -1);
    renderer.setSkeleton(build.skeleton, view.selectedBone, build.templateBoneCount);
    cam.yaw = s.yaw ?? 0.45;
    cam.pitch = s.pitch ?? 0.1;
    cam.distance = s.distance ?? 3.2;
    if (s.target) cam.target = s.target;
    if (s.compare) {
      cmp.test = s.compare;
      cmp.amount = s.compareAmount ?? 1;
      setCompare(true);
      renderer.resize();
      meshView.setPose(solvePose(build.skeleton, jointTestPose(build.skeleton, cmp.test, cmp.amount)).skin);
      meshView.renderSplit(cam, canvas.width, canvas.height, cmp.highlight ? build.skeleton.bones.findIndex((b) => b.name === JOINT_TESTS[cmp.test].bone) : -1, panelInset());
      await raf();
      return;
    }
    if (cmp.on) setCompare(false);
    if (shotStyle && shotStyle !== 'clay') {
      surfaceStyle = shotStyle;
      rebuildLowpoly();
      for (let i = 0; i < 600 && !lp.ready; i++) await new Promise((r) => setTimeout(r, 100));
      applyPose();
      renderer.resize();
      meshView.setPose(posed!.skin);
      meshView.renderSingle(cam, canvas.width, canvas.height, view.mode === 'weight' ? view.selectedBone : -1);
      surfaceStyle = 'clay';
      await raf();
      return;
    }
    applyPose();
    renderer.render(cam, style, view);
    await raf();
  },
  sprites: async (s) => {
    benchRunning = true;
    // 생성 메시 설계: 명령줄이 원본 메시 파일을 base64로 넘겨 줍니다.
    if (s.design.style === 'generated' && s.design.source && s.sourceB64) {
      const bytes = Uint8Array.from(atob(s.sourceB64), (c) => c.charCodeAt(0));
      genSource = { bytes, file: s.design.source.file, hash: s.design.source.hash, foldFingers: s.design.source.foldFingers, template: s.design.template };
    }
    applyDesign(s.design);
    const r = await makeSprites({ ...DEFAULT_SPRITE_OPTIONS, ...(s.options ?? {}) });
    return { png: r.canvas.toDataURL('image/png').split(',')[1], meta: r.meta, seconds: r.seconds };
  },
};

bindUi();
initUi();
bindTimeline();
commitVersion('처음');
rebuild();
requestAnimationFrame(frame);

// 화면 흐름 확인 스크립트(scripts/bench/ui-plant.ts)가 끝점 위치를 알 수 있게 합니다.
(window as unknown as { rigsmithDebug: unknown }).rigsmithDebug = {
  /** 확인 스크립트용: 카메라 위치를 직접 정합니다. */
  camera: (c: Partial<Camera>) => { Object.assign(cam, c); autoSpin = false; },
  /** 확인 스크립트용: 보조 본 웨이트 모양을 바꾸고 비교 메시를 다시 만듭니다. */
  /** 확인 스크립트용: 비교 화면에서 시험 본 색 표시 끄기 */
  cmpHighlight: (on: boolean) => { cmp.highlight = on; },
  /** 확인 스크립트용: 다시 보고 고치기에 보내는 그림(위·옆·3/4) */
  views: () => captureViews(),
  /** 확인 스크립트용: 설계 적용 */
  design: (json: string) => { const p = parseDesign(json); if (p.design) { applyDesign(p.design); frameCamera(); commitVersion(`불러오기: ${p.design.name}`); } return p.errors; },
  helperShape: (shape: HelperShape) => { helperOptions.shape = shape; if (cmp.on) { buildCompareMesh(); updateCompareStats(); } },
  /** 화면 성능 확인: 캔버스 크기, 최근 프레임 간격, GPU 시간, 자세 계산(CPU) 시간 */
  perf: () => {
    const g = renderer.gpuSamples.slice(-60);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) applyPose();
    const poseMs = (performance.now() - t0) / 20;
    return {
      scale: renderer.renderScale, canvas: [canvas.width, canvas.height], css: [canvas.clientWidth, canvas.clientHeight], dpr: window.devicePixelRatio,
      frameMs: frameTimes.reduce((a, b) => a + b, 0) / Math.max(1, frameTimes.length),
      gpuMs: g.length ? g.reduce((a, b) => a + b, 0) / g.length : null,
      poseCpuMs: poseMs,
    };
  },
  tipScreen: () => {
    if (selectedPlant < 0) return null;
    const t = plantTip(selectedPlant);
    return t ? worldToScreen(cam, t, canvas.clientWidth, canvas.clientHeight) : null;
  },
};
