// 스키닝 메시 그리기(관절 비교 화면). 같은 캔버스를 좌우로 나눠 LBS와 DQS를 나란히 그립니다.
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
uniform vec4 uBones[${MAX_BONES * 2}]; // 본마다 회전 q, 이동 t
uniform int uDQS;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uFocal;
uniform vec2 uRes;
uniform int uSel;
out vec3 vNor;
out float vSel;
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
  vec3 c = transpose(uCamRot) * (p - uCamPos);
  float near = 0.05, far = 40.0;
  gl_Position = vec4(c.x * uFocal * 2.0 * uRes.y / uRes.x, c.y * uFocal * 2.0, (c.z * (far + near) - 2.0 * far * near) / (far - near), c.z);
}
`;

const FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vNor;
in float vSel;
uniform vec3 uColor;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNor) * (gl_FrontFacing ? 1.0 : -1.0);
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
    for (const n of ['uBones', 'uDQS', 'uCamPos', 'uCamRot', 'uFocal', 'uRes', 'uColor', 'uSel']) this.loc[n] = gl.getUniformLocation(p, n);
    this.vao = gl.createVertexArray()!;
  }

  setMesh(mesh: Mesh, sd: SkinData) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    const buf = (data: ArrayBufferView, name: string, size: number, type: number, integer = false) => {
      const b = gl.createBuffer();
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
    const ib = gl.createBuffer();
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
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }
}
