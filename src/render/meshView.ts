// 스키닝 메시 그리기.
//  - 관절 비교 화면: 같은 캔버스를 좌우로 나눠 LBS와 DQS를 나란히 그립니다.
//  - 로우폴리 미리보기: 정점색 + 면 법선(평면 셰이딩) 메시를 LBS로 한 화면에 그립니다. GLB와 같은 메시·웨이트입니다.
// 카메라 식은 레이마칭 화면과 같습니다(src/render/raymarch.ts cameraBasis).
import type { Mesh } from '../core/mesh.ts';
import type { RigidXf } from '../core/pose.ts';
import type { SkinData } from '../core/skinning.ts';
import { type Camera, cameraBasis } from './raymarch.ts';

const MAX_BONES = 160;

const VS = /* glsl */ `#version 300 es
in vec3 aPos;
in vec3 aNor;
in uvec4 aJoint;
in vec4 aW;
in vec3 aCol;
uniform vec4 uBones[${MAX_BONES * 2}]; // 본마다 회전 q, 이동 t
uniform int uDQS;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uFocal;
uniform vec2 uRes;
uniform int uSel;
uniform float uOrtho; // 0이면 원근, 아니면 정사영 화면 반높이(m)
out vec3 vNor;
out float vSel;
out vec3 vCol;
out vec3 vWorld;
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 qmul(vec4 a, vec4 b) { return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
void main() {
  vec3 p = vec3(0.0);
  vec3 n = vec3(0.0);
  float sel = 0.0;
  if (uDQS == 0) {
    for (int k = 0; k < 4; k++) {
      float w = aW[k];
      int j = int(aJoint[k]);
      vec4 q = uBones[j * 2];
      vec3 t = uBones[j * 2 + 1].xyz;
      p += w * (qrot(q, aPos) + t);
      n += w * qrot(q, aNor);
      if (j == uSel) sel += w;
    }
  } else {
    vec4 r = vec4(0.0);
    vec4 d = vec4(0.0);
    vec4 q0 = uBones[int(aJoint[0]) * 2];
    for (int k = 0; k < 4; k++) {
      float w = aW[k];
      int j = int(aJoint[k]);
      vec4 q = uBones[j * 2];
      vec3 t = uBones[j * 2 + 1].xyz;
      float s = dot(q0, q) < 0.0 ? -w : w;
      r += s * q;
      d += s * 0.5 * qmul(vec4(t, 0.0), q);
      if (j == uSel) sel += w;
    }
    float l = length(r);
    r /= l;
    d /= l;
    p = qrot(r, aPos) + 2.0 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz));
    n = qrot(r, aNor);
  }
  vNor = normalize(n);
  vSel = sel;
  vCol = aCol;
  vWorld = p;
  vec3 c = transpose(uCamRot) * (p - uCamPos);
  float near = 0.05, far = 40.0;
  if (uOrtho > 0.0) {
    gl_Position = vec4(c.x / (uOrtho * uRes.x / uRes.y), c.y / uOrtho, (c.z - near) / (far - near) * 2.0 - 1.0, 1.0);
    return;
  }
  gl_Position = vec4(c.x * uFocal * 2.0 * uRes.y / uRes.x, c.y * uFocal * 2.0, (c.z * (far + near) - 2.0 * far * near) / (far - near), c.z);
}
`;

const FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vNor;
in float vSel;
in vec3 vCol;
in vec3 vWorld;
uniform vec3 uColor;
uniform int uUseCol;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNor) * (gl_FrontFacing ? 1.0 : -1.0);
  if (uUseCol == 1) {
    // 로우폴리: 면 단색. 해 + 하늘·땅 반사광(위는 푸르게, 아래는 따뜻하게)
    vec3 L = normalize(vec3(0.5, 0.85, 0.45));
    float diff = max(dot(n, L), 0.0);
    vec3 amb = mix(vec3(0.32, 0.27, 0.24), vec3(0.42, 0.46, 0.55), n.y * 0.5 + 0.5);
    vec3 base = mix(vCol, vec3(0.95, 0.55, 0.2), clamp(vSel, 0.0, 1.0) * 0.8);
    vec3 col = base * (amb + vec3(1.0, 0.96, 0.9) * diff * 0.85);
    outColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
    return;
  }
  vec3 L = normalize(vec3(0.55, 0.9, 0.35));
  float diff = clamp((dot(n, L) + 0.3) / 1.3, 0.0, 1.0);
  vec3 base = mix(uColor, vec3(0.95, 0.55, 0.2), clamp(vSel, 0.0, 1.0) * 0.8);
  vec3 col = base * (0.25 + 0.8 * diff) + vec3(0.25, 0.28, 0.35) * pow(1.0 - abs(n.z), 3.0) * 0.0;
  outColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}
`;

export class MeshView {
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private count = 0;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private bones = new Float32Array(MAX_BONES * 8);
  private buffers: WebGLBuffer[] = [];
  private hasColors = false;

  constructor(private gl: WebGL2RenderingContext) {
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    this.prog = p;
    for (const n of ['uBones', 'uDQS', 'uCamPos', 'uCamRot', 'uFocal', 'uRes', 'uColor', 'uSel', 'uUseCol', 'uOrtho']) this.loc[n] = gl.getUniformLocation(p, n);
    this.vao = gl.createVertexArray()!;
  }

  /** colors를 주면 정점색으로 그립니다(로우폴리). 없으면 한 색(관절 비교). */
  setMesh(mesh: Mesh, sd: SkinData, colors?: Float32Array) {
    const gl = this.gl;
    for (const b of this.buffers) gl.deleteBuffer(b);
    this.buffers = [];
    this.hasColors = !!colors;
    gl.bindVertexArray(this.vao);
    const buf = (data: ArrayBufferView, name: string, size: number, type: number, integer = false) => {
      const b = gl.createBuffer()!;
      this.buffers.push(b);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const l = gl.getAttribLocation(this.prog, name);
      gl.enableVertexAttribArray(l);
      if (integer) gl.vertexAttribIPointer(l, size, type, 0, 0);
      else gl.vertexAttribPointer(l, size, type, false, 0, 0);
    };
    buf(mesh.positions, 'aPos', 3, gl.FLOAT);
    buf(mesh.normals, 'aNor', 3, gl.FLOAT);
    buf(sd.joints, 'aJoint', 4, gl.UNSIGNED_SHORT, true);
    buf(sd.weights, 'aW', 4, gl.FLOAT);
    buf(colors ?? new Float32Array(mesh.positions.length).fill(0.7), 'aCol', 3, gl.FLOAT);
    const ib = gl.createBuffer()!;
    this.buffers.push(ib);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
    this.count = mesh.indices.length;
    gl.bindVertexArray(null);
  }

  setPose(skin: RigidXf[]) {
    if (skin.length > MAX_BONES) throw new Error(`본은 ${MAX_BONES}개까지 그립니다.`);
    skin.forEach((s, i) => {
      this.bones.set(s.q, i * 8);
      this.bones.set([s.t[0], s.t[1], s.t[2], 0], i * 8 + 4);
    });
  }

  /** 캔버스를 좌우로 나눠 왼쪽 LBS, 오른쪽 DQS */
  renderSplit(cam: Camera, w: number, h: number, selBone: number, leftInset = 0) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);
    const b = cameraBasis(cam);
    gl.uniform4fv(this.loc.uBones, this.bones);
    gl.uniform3fv(this.loc.uCamPos, b.pos);
    gl.uniformMatrix3fv(this.loc.uCamRot, false, [...b.right, ...b.up, ...b.fwd]);
    gl.uniform1f(this.loc.uFocal, b.focal);
    gl.uniform1i(this.loc.uSel, selBone);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.15, 0.15, 0.18, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const half = Math.floor((w - leftInset) / 2);
    for (const side of [0, 1]) {
      const x0 = leftInset + side * half;
      gl.viewport(x0, 0, half, h);
      gl.scissor(x0, 0, half, h);
      gl.clearColor(side ? 0.2 : 0.17, side ? 0.19 : 0.17, side ? 0.22 : 0.2, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform2f(this.loc.uRes, half, h);
      gl.uniform1i(this.loc.uDQS, side);
      gl.uniform3f(this.loc.uColor, 0.78, 0.66, 0.6);
      gl.uniform1i(this.loc.uUseCol, 0);
      gl.uniform1f(this.loc.uOrtho, 0);
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  /** 한 화면에 LBS로 그립니다(로우폴리 미리보기). selBone 웨이트를 주황으로 칠합니다. */
  renderSingle(cam: Camera, w: number, h: number, selBone: number, opt: { ortho?: number; clear?: [number, number, number, number] } = {}) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.DEPTH_TEST);
    const b = cameraBasis(cam);
    gl.uniform4fv(this.loc.uBones, this.bones);
    gl.uniform3fv(this.loc.uCamPos, b.pos);
    gl.uniformMatrix3fv(this.loc.uCamRot, false, [...b.right, ...b.up, ...b.fwd]);
    gl.uniform1f(this.loc.uFocal, b.focal);
    gl.uniform1i(this.loc.uSel, selBone);
    gl.uniform2f(this.loc.uRes, w, h);
    gl.uniform1i(this.loc.uDQS, 0);
    gl.uniform1i(this.loc.uUseCol, this.hasColors ? 1 : 0);
    gl.uniform3f(this.loc.uColor, 0.78, 0.66, 0.6);
    gl.uniform1f(this.loc.uOrtho, opt.ortho ?? 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(...(opt.clear ?? [0.2, 0.21, 0.24, 1]));
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }
}
