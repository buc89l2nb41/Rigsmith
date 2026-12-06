// WebGL2 레이마칭 렌더러. 부품 배열을 유니폼으로 올리고 화면 전체 삼각형 하나를 그립니다.
// 그 위에 뼈대(선·점)를 겹쳐 그립니다.
import { type Vec3, v3 } from '../core/math.ts';
import { type Part, type PreparedPart, SHAPE_ID, prepareParts } from '../core/parts.ts';
import type { Skeleton } from '../core/skeleton.ts';
import { PROFILE_HEAD, profilePointCount } from '../core/profile.ts';
import { PATTERN_ID } from '../core/pattern.ts';
import { MAX_EXTRA, PATTERN_PTR, OVERLAY_FRAG, OVERLAY_VERT, PART_STRIDE, VERT, fragSource } from './shader.ts';

export const MAX_PARTS = 128;

export interface Camera {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
  fovY: number; // 라디안
}

export interface StyleParams {
  noiseAmp: number;
  noiseFreq: number;
  jelly: number;
}

export interface ViewParams {
  mode: 'surface' | 'weight';
  selectedBone: number;
  showSkeleton: boolean;
}

/** 셰이더와 같은 카메라 식. 화면 클릭을 광선으로 바꿀 때도 씁니다. */
export function cameraBasis(cam: Camera) {
  const cp = Math.cos(cam.pitch);
  const fwd: Vec3 = [-Math.sin(cam.yaw) * cp, -Math.sin(cam.pitch), -Math.cos(cam.yaw) * cp];
  const pos = v3.sub(cam.target, v3.scale(fwd, cam.distance));
  const right = v3.norm(v3.cross(fwd, [0, 1, 0]));
  const up = v3.cross(right, fwd);
  return { pos, fwd, right, up, focal: 0.5 / Math.tan(cam.fovY / 2) };
}

/** 화면 좌표(CSS 픽셀) → 광선 */
export function screenRay(cam: Camera, x: number, y: number, w: number, h: number): { ro: Vec3; rd: Vec3 } {
  const b = cameraBasis(cam);
  const u = (x - 0.5 * w) / h;
  const vv = (0.5 * h - y) / h;
  const rd = v3.norm(v3.add(v3.add(v3.scale(b.right, u), v3.scale(b.up, vv)), v3.scale(b.fwd, b.focal)));
  return { ro: b.pos, rd };
}

/** 월드 점 → 화면 좌표(CSS 픽셀). 카메라 뒤면 null */
export function worldToScreen(cam: Camera, p: Vec3, w: number, h: number): { x: number; y: number } | null {
  const b = cameraBasis(cam);
  const d = v3.sub(p, b.pos);
  const z = v3.dot(d, b.fwd);
  if (z <= 1e-4) return null;
  const u = (v3.dot(d, b.right) / z) * b.focal;
  const vv = (v3.dot(d, b.up) / z) * b.focal;
  return { x: u * h + 0.5 * w, y: 0.5 * h - vv * h };
}

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class RaymarchRenderer {
  readonly gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private overlay: WebGLProgram;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private oloc: Record<string, WebGLUniformLocation | null> = {};
  private quadVao: WebGLVertexArrayObject;
  private overlayVao: WebGLVertexArrayObject;
  private overlayBuf: WebGLBuffer;
  private lineCount = 0;
  private pointCount = 0;
  private partData = new Float32Array(MAX_PARTS * PART_STRIDE * 4);
  /** 윤곽 껍질의 홈·조절점(shader.ts uExtra) */
  private extraData = new Float32Array(MAX_EXTRA * 4);
  private count = 0;
  private bound: [number, number, number, number] = [0, 1, 0, 1];
  private timer: TimerExt | null;
  private pending: WebGLQuery[] = [];
  gpuSamples: number[] = [];
  renderScale = 1;
  private planeData = new Float32Array(12 * 4);
  private planeCount = 0;

  /** 웨이트 보기에 쓰는 경첩 관절 면(최대 4개) */
  setJointPlanes(planes: { parent: number; child: number; center: Vec3; normal: Vec3; halfWidth: number }[]): void {
    this.planeData.fill(0);
    this.planeCount = Math.min(4, planes.length);
    planes.slice(0, 4).forEach((pl, k) => {
      this.planeData.set([...pl.center, pl.halfWidth], k * 12);
      this.planeData.set([...pl.normal, 0], k * 12 + 4);
      this.planeData.set([pl.parent, pl.child, 0, 0], k * 12 + 8);
    });
  }
  /** 측정할 때 창 크기와 상관없이 기준 해상도를 고정합니다(배율은 그 위에 곱합니다). */
  fixedSize: [number, number] | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2를 쓸 수 없습니다.');
    this.gl = gl;
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    this.prog = this.link(VERT, fragSource(MAX_PARTS));
    for (const n of ['uParts', 'uExtra', 'uCount', 'uRes', 'uCamPos', 'uCamRot', 'uFocal', 'uBound', 'uNoiseAmp', 'uNoiseFreq', 'uJelly', 'uViewMode', 'uSelBone', 'uPlanes', 'uPlaneCount']) {
      this.loc[n] = gl.getUniformLocation(this.prog, n);
    }
    this.overlay = this.link(OVERLAY_VERT, OVERLAY_FRAG);
    for (const n of ['uCamPos', 'uCamRot', 'uFocal', 'uRes', 'uPointSize', 'uRound']) this.oloc[n] = gl.getUniformLocation(this.overlay, n);

    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(this.prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.overlayVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.overlayVao);
    this.overlayBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayBuf);
    const oPos = gl.getAttribLocation(this.overlay, 'aPos');
    const oCol = gl.getAttribLocation(this.overlay, 'aColor');
    gl.enableVertexAttribArray(oPos);
    gl.vertexAttribPointer(oPos, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(oCol);
    gl.vertexAttribPointer(oCol, 4, gl.FLOAT, false, 28, 12);
    gl.bindVertexArray(null);
  }

  get gpuName(): string {
    const gl = this.gl;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }

  get hasGpuTimer(): boolean {
    return this.timer !== null;
  }

  private link(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
    return p;
  }

  /** boneIndex: 본 이름 → 번호. 웨이트 보기에서 고른 본과 비교할 때 씁니다. */
  setParts(parts: Part[], boneIndex?: Map<string, number>): void {
    if (parts.length > MAX_PARTS) throw new Error(`부품은 ${MAX_PARTS}개까지입니다.`);
    const pps: PreparedPart[] = prepareParts(parts);
    const d = this.partData;
    d.fill(0);
    const ex = this.extraData;
    ex.fill(0);
    let extraAt = 0;
    const lo: Vec3 = [1e9, 1e9, 1e9];
    const hi: Vec3 = [-1e9, -1e9, -1e9];
    pps.forEach((pp, i) => {
      const o = i * PART_STRIDE * 4;
      const { part, rot, bound, k, band, parent } = pp;
      d.set([...part.position, SHAPE_ID[part.shape]], o);
      // R^T의 행 = R의 열
      d.set([rot[0], rot[3], rot[6], k], o + 4);
      d.set([rot[1], rot[4], rot[7], band], o + 8);
      d.set([rot[2], rot[5], rot[8], parent], o + 12);
      if (part.shape === 'profile') {
        const s = part.size;
        const n = profilePointCount(s);
        if (extraAt + 1 + n > MAX_EXTRA) throw new Error(`윤곽 껍질 조절점이 너무 많습니다(화면에 담을 수 있는 칸 ${MAX_EXTRA}개).`);
        d.set([extraAt, n + s[6], s[0], s[1]], o + 16); // 소수 부분 = 단면 가운데 높이(0.05~0.95)
        ex.set([s[2], s[3], s[4], s[5]], extraAt * 4);
        ex.set(s.slice(PROFILE_HEAD, PROFILE_HEAD + n * 4), (extraAt + 1) * 4);
        extraAt += 1 + n;
      } else d.set([part.size[0] ?? 0, part.size[1] ?? 0, part.size[2] ?? 0, part.size[3] ?? 0], o + 16);
      let colorW = boneIndex?.get(part.bone) ?? -1;
      if (part.pattern && extraAt + 2 <= MAX_EXTRA) {
        // 무늬 칸이 모자라면 무늬 없이 그립니다(내보내기 정점색에는 들어감).
        const pt = part.pattern;
        ex.set([...pt.color, PATTERN_ID[pt.kind]], extraAt * 4);
        ex.set([pt.size ?? 0.05, pt.count ?? 6, pt.amount ?? 0.5, 0], (extraAt + 1) * 4);
        colorW = Math.max(0, colorW) + PATTERN_PTR * (extraAt + 1);
        extraAt += 2;
      }
      d.set([...part.color, colorW], o + 20);
      d.set([...bound.center, bound.radius], o + 24);
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], bound.center[a] - bound.radius - k);
        hi[a] = Math.max(hi[a], bound.center[a] + bound.radius + k);
      }
    });
    this.count = pps.length;
    const c = v3.scale(v3.add(lo, hi), 0.5);
    this.bound = [c[0], c[1], c[2], v3.len(v3.sub(hi, lo)) / 2 + 0.05];
  }

  /** 뼈대 선과 관절 점을 올립니다. */
  setSkeleton(sk: Skeleton | null, selected: number | Set<number> = -1, templateCount = Infinity): void {
    const gl = this.gl;
    if (!sk) { this.lineCount = 0; this.pointCount = 0; return; }
    const sel = typeof selected === 'number' ? new Set([selected]) : selected;
    const v: number[] = [];
    // 고른 본: 노랑, 보조 본: 흐린 회색, 심은 본: 분홍, 틀 본: 흰색
    const col = (i: number, helper: boolean): number[] =>
      sel.has(i) ? [1, 0.85, 0.2, 1] : helper ? [0.6, 0.6, 0.7, 0.45] : i >= templateCount ? [1, 0.55, 0.8, 0.95] : [0.92, 0.95, 1, 0.9];
    sk.bones.forEach((b, i) => {
      const c = col(i, !!b.helper);
      v.push(...b.head, ...c, ...b.tail, ...c);
    });
    this.lineCount = sk.bones.length * 2;
    sk.bones.forEach((b, i) => v.push(...b.head, ...col(i, !!b.helper)));
    // 사슬 끝점(자식이 없는 본의 꼬리)도 점으로 그립니다. 심은 사슬은 이 점을 끌어 방향과 길이를 바꿉니다.
    const hasChild = new Set(sk.bones.map((b) => b.parent));
    let tips = 0;
    sk.bones.forEach((b, i) => { if (!hasChild.has(b.name) && !b.helper) { v.push(...b.tail, ...col(i, false)); tips++; } });
    this.pointCount = sk.bones.length + tips;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overlayBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.DYNAMIC_DRAW);
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const baseW = this.fixedSize ? this.fixedSize[0] : this.canvas.clientWidth * dpr;
    const baseH = this.fixedSize ? this.fixedSize[1] : this.canvas.clientHeight * dpr;
    const w = Math.max(1, Math.round(baseW * this.renderScale));
    const h = Math.max(1, Math.round(baseH * this.renderScale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render(cam: Camera, style: StyleParams, view: ViewParams = { mode: 'surface', selectedBone: -1, showSkeleton: false }): void {
    const gl = this.gl;
    this.resize();
    this.collectTimers();
    let q: WebGLQuery | null = null;
    if (this.timer && this.pending.length < 8) {
      q = gl.createQuery();
      gl.beginQuery(this.timer.TIME_ELAPSED_EXT, q!);
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.quadVao);
    const L = this.loc;
    const b = cameraBasis(cam);
    gl.uniform4fv(L.uParts, this.partData);
    gl.uniform4fv(L.uExtra, this.extraData);
    gl.uniform1i(L.uCount, this.count);
    gl.uniform2f(L.uRes, this.canvas.width, this.canvas.height);
    gl.uniform3fv(L.uCamPos, b.pos);
    gl.uniformMatrix3fv(L.uCamRot, false, [...b.right, ...b.up, ...b.fwd]);
    gl.uniform1f(L.uFocal, b.focal);
    gl.uniform4fv(L.uBound, this.bound);
    gl.uniform1f(L.uNoiseAmp, style.noiseAmp);
    gl.uniform1f(L.uNoiseFreq, style.noiseFreq);
    gl.uniform1f(L.uJelly, style.jelly);
    gl.uniform1i(L.uViewMode, view.mode === 'weight' ? 1 : 0);
    gl.uniform1i(L.uSelBone, view.selectedBone);
    gl.uniform4fv(L.uPlanes, this.planeData);
    gl.uniform1i(L.uPlaneCount, this.planeCount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (view.showSkeleton && this.lineCount > 0) {
      gl.useProgram(this.overlay);
      gl.bindVertexArray(this.overlayVao);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const O = this.oloc;
      gl.uniform3fv(O.uCamPos, b.pos);
      gl.uniformMatrix3fv(O.uCamRot, false, [...b.right, ...b.up, ...b.fwd]);
      gl.uniform1f(O.uFocal, b.focal);
      gl.uniform2f(O.uRes, this.canvas.width, this.canvas.height);
      gl.uniform1f(O.uPointSize, Math.max(3, 6 * this.renderScale * (window.devicePixelRatio || 1)));
      gl.uniform1i(O.uRound, 0);
      gl.drawArrays(gl.LINES, 0, this.lineCount);
      gl.uniform1i(O.uRound, 1);
      gl.drawArrays(gl.POINTS, this.lineCount, this.pointCount);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    if (q && this.timer) {
      gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.pending.push(q);
    }
  }

  private collectTimers(): void {
    if (!this.timer) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) this.gpuSamples.push(ns / 1e6);
      gl.deleteQuery(q);
      this.pending.shift();
    }
    if (this.gpuSamples.length > 2000) this.gpuSamples.splice(0, this.gpuSamples.length - 2000);
  }
}
