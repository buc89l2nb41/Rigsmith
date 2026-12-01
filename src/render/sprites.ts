// 스프라이트 시트: GLB에 구운 것과 같은 동작 클립을 여러 방향에서 정사영으로 그려 한 장의 PNG로 묶습니다.
// 메시·웨이트도 GLB와 같은 것을 씁니다(LBS). 배경은 투명합니다.
// 줄 = (클립, 방향), 칸 = 프레임. 칸마다 캐릭터의 바닥점(발밑 가운데)이 같은 픽셀에 옵니다.
import { bakeClip } from '../core/export.ts';
import { type Quat, type Vec3, quatConj, quatMul, quatNorm, quatRotate, v3 } from '../core/math.ts';
import type { Mesh } from '../core/mesh.ts';
import type { Animator, ClipDef } from '../core/creature.ts';
import type { RigidXf } from '../core/pose.ts';
import type { Skeleton } from '../core/skeleton.ts';
import type { SkinData } from '../core/skinning.ts';
import type { MeshView } from './meshView.ts';
import { type Camera, cameraBasis } from './raymarch.ts';

export interface SpriteClip { name: string; mode: string; period: number; frames: number }
export interface SpriteOptions {
  /** 칸 한 변(픽셀) */
  cell: number;
  /** 4 또는 8 방향 */
  directions: 4 | 8;
  /** 내려다보는 각(도). 0이면 정면 수평 */
  pitchDeg: number;
  /** 생략하면 틀의 구울 클립을 씁니다(주기 1.5초 이하는 8프레임, 그보다 길면 6프레임) */
  clips?: SpriteClip[];
  /** 가장자리를 부드럽게: 이 배수로 그린 뒤 줄입니다 */
  supersample: number;
}

export const DEFAULT_SPRITE_OPTIONS: SpriteOptions = {
  cell: 128,
  directions: 8,
  pitchDeg: 20,
  supersample: 2,
};

/** 방향 이름: 카메라 yaw 0 = 캐릭터 정면이 보임(S). yaw가 늘면 카메라가 캐릭터 왼쪽으로 돌아, 화면에서 캐릭터가 왼쪽(W)을 봅니다. */
const DIR8 = ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'];

export interface SpriteMeta {
  format: 'rigsmith.sprites';
  version: 1;
  name: string;
  style: string;
  image: { width: number; height: number };
  cell: number;
  /** 칸 안에서 캐릭터 바닥점의 픽셀 위치(왼쪽 위 기준) */
  pivot: { x: number; y: number };
  pixelsPerMeter: number;
  pitchDeg: number;
  directions: { name: string; yawDeg: number }[];
  clips: { name: string; fps: number; frames: number; loop: true; rowStart: number }[];
  /** 줄 순서: clips 순서대로, 클립마다 directions 순서대로 한 줄 */
  rows: { clip: string; direction: string; y: number }[];
}

/** 구운 클립 프레임 → 본마다 스킨 변환(자세 월드 × 바인드 월드⁻¹) */
function skinFromFrame(sk: Skeleton, worldRot: Quat[], heads: Vec3[]): RigidXf[] {
  return sk.bones.map((b, i) => {
    const q = quatNorm(quatMul(worldRot[i], quatConj(b.rotation)));
    return { q, t: v3.sub(heads[i], quatRotate(q, b.head)) };
  });
}

export function renderSpriteSheet(
  gl: WebGL2RenderingContext,
  view: MeshView,
  input: { name: string; style: string; skeleton: Skeleton; animator: () => Animator; clips: ClipDef[]; mesh: Mesh; skin: SkinData; colors: Float32Array },
  opt: SpriteOptions = DEFAULT_SPRITE_OPTIONS,
): { canvas: HTMLCanvasElement; meta: SpriteMeta } {
  const ss = Math.max(1, Math.round(opt.supersample));
  const big = opt.cell * ss;
  const dirs = (opt.directions === 4 ? [0, 2, 4, 6] : [0, 1, 2, 3, 4, 5, 6, 7]).map((k) => ({ name: DIR8[k], yawDeg: k * 45 }));
  const clips: SpriteClip[] = opt.clips ?? input.clips.map((c) => ({ ...c, frames: c.period <= 1.5 ? 8 : 6 }));
  const cols = Math.max(...clips.map((c) => c.frames));
  const rowsN = clips.length * dirs.length;
  const sheet = document.createElement('canvas');
  sheet.width = cols * opt.cell;
  sheet.height = rowsN * opt.cell;
  const ctx = sheet.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const tmp = document.createElement('canvas');
  tmp.width = big;
  tmp.height = big;
  const tctx = tmp.getContext('2d')!;

  // 화면 틀: 몸 크기에 맞춘 고정 정사영. 모든 칸이 같은 틀이라 바닥점(원점)이 같은 픽셀에 옵니다.
  const P = input.mesh.positions;
  let ext = 0, H = 0;
  for (let i = 0; i < P.length; i += 3) { ext = Math.max(ext, Math.abs(P[i]), Math.abs(P[i + 2])); H = Math.max(H, P[i + 1]); }
  const half = Math.max(H * 0.6, ext * 1.1);
  const pitch = (opt.pitchDeg * Math.PI) / 180;
  const target: Vec3 = [0, Math.min(H * 0.5, half * 0.8), 0];

  // 오프스크린 프레임버퍼
  const fb = gl.createFramebuffer()!;
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, big, big, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const depth = gl.createRenderbuffer()!;
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, big, big);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  const px = new Uint8Array(big * big * 4);
  const img = new ImageData(big, big);

  view.setMesh(input.mesh, input.skin, input.colors);
  const meta: SpriteMeta = {
    format: 'rigsmith.sprites', version: 1, name: input.name, style: input.style,
    image: { width: sheet.width, height: sheet.height }, cell: opt.cell, pivot: { x: 0, y: 0 },
    pixelsPerMeter: opt.cell / (2 * half), pitchDeg: opt.pitchDeg, directions: dirs, clips: [], rows: [],
  };
  // 바닥점(원점)의 화면 위치: 정사영이라 방향과 상관없이 같습니다.
  {
    const b = cameraBasis({ target, yaw: 0, pitch, distance: 10, fovY: 0.75 });
    const y = v3.dot(v3.sub([0, 0, 0], target), b.up);
    meta.pivot = { x: opt.cell / 2, y: Math.round((0.5 - y / (2 * half)) * opt.cell * 100) / 100 };
  }
  let row = 0;
  for (const clip of clips) {
    const fps = clip.frames / clip.period;
    const baked = bakeClip(input.skeleton, input.animator, clip.mode, clip.period, fps, clip.name);
    meta.clips.push({ name: clip.name, fps: Math.round(fps * 1000) / 1000, frames: clip.frames, loop: true, rowStart: row });
    for (const d of dirs) {
      const cam: Camera = { target, yaw: (d.yawDeg * Math.PI) / 180, pitch, distance: 10, fovY: 0.75 };
      meta.rows.push({ clip: clip.name, direction: d.name, y: row * opt.cell });
      // 구운 클립의 마지막 프레임은 첫 프레임과 같으므로(반복) 뺍니다.
      for (let k = 0; k < clip.frames; k++) {
        const f = baked.frames[k];
        view.setPose(skinFromFrame(input.skeleton, f.worldRot, f.heads ?? []));
        view.renderSingle(cam, big, big, -1, { ortho: half, clear: [0, 0, 0, 0] });
        gl.readPixels(0, 0, big, big, gl.RGBA, gl.UNSIGNED_BYTE, px);
        for (let y = 0; y < big; y++) img.data.set(px.subarray((big - 1 - y) * big * 4, (big - y) * big * 4), y * big * 4);
        tctx.putImageData(img, 0, 0);
        ctx.drawImage(tmp, 0, 0, big, big, k * opt.cell, row * opt.cell, opt.cell, opt.cell);
      }
      row++;
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb);
  gl.deleteTexture(tex);
  gl.deleteRenderbuffer(depth);
  return { canvas: sheet, meta };
}
