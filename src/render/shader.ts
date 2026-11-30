// 클레이·젤리 레이마칭 셰이더. 부품 SDF와 smooth-min 식은 src/core/parts.ts와 같습니다.
// 부품 하나는 vec4 7개로 올립니다.
//  0: 위치.xyz, 모양 번호   1~3: 월드→로컬 회전 행(R^T 행), 1.w = k, 2.w = 웨이트 띠 폭, 3.w = 부모 부품 번호(-1 없음)
//  4: 크기                  5: 색.rgb, 본 번호             6: 감싸는 구 중심.xyz, 반지름

export const PART_STRIDE = 7;

export const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

export function fragSource(maxParts: number): string {
  return /* glsl */ `#version 300 es
precision highp float;
#define MAX_PARTS ${maxParts}
#define STRIDE ${PART_STRIDE}
uniform vec4 uParts[MAX_PARTS * STRIDE];
uniform int uCount;
uniform vec2 uRes;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uFocal;
uniform vec4 uBound;       // 장면 전체를 감싸는 구
uniform float uNoiseAmp;   // 살결 노이즈 세기(m)
uniform float uNoiseFreq;
uniform float uJelly;      // 0 = 점토, 1 = 젤리
uniform int uViewMode;     // 0 = 표면 색, 1 = 고른 본의 웨이트
uniform int uSelBone;
// 경첩 관절 면(팔꿈치·무릎) 4개: [중심.xyz, 반폭], [법선.xyz, 0], [부모 본, 자식 본, 0, 0]. core/weights.ts jointPlanes와 같습니다.
uniform vec4 uPlanes[12];
uniform int uPlaneCount;
out vec4 outColor;

float sdRoundCone(vec3 p, float r1, float r2, float h) {
  float b = (r1 - r2) / h;
  float a = sqrt(max(0.0, 1.0 - b * b));
  vec2 q = vec2(length(p.xz), p.y);
  float k = dot(q, vec2(-b, a));
  if (k < 0.0) return length(q) - r1;
  if (k > a * h) return length(q - vec2(0.0, h)) - r2;
  return dot(q, vec2(a, b)) - r1;
}

float sdShape(int type, vec3 q, vec4 s) {
  if (type == 0) { q.y -= clamp(q.y, 0.0, s.x); return length(q) - s.y; }
  if (type == 1) {
    float k0 = length(q / s.xyz);
    float k1 = length(q / (s.xyz * s.xyz));
    return k0 * (k0 - 1.0) / max(k1, 1e-9);
  }
  if (type == 2) return sdRoundCone(q, s.y, s.z, s.x);
  vec3 w = abs(q) - s.xyz + s.w;
  return length(max(w, 0.0)) + min(max(w.x, max(w.y, w.z)), 0.0) - s.w;
}

float partDist(int i, vec3 p) {
  int o = i * STRIDE;
  vec3 d = p - uParts[o].xyz;
  vec3 q = vec3(dot(uParts[o + 1].xyz, d), dot(uParts[o + 2].xyz, d), dot(uParts[o + 3].xyz, d));
  return sdShape(int(uParts[o].w), q, uParts[o + 4]);
}

float skin(vec3 p) {
  vec3 f = p * uNoiseFreq;
  return uNoiseAmp * (sin(f.x) * sin(f.y * 1.3 + 1.7) * sin(f.z * 0.9 + 0.4)
       + 0.5 * sin(f.x * 2.1 + 3.0) * sin(f.y * 2.3) * sin(f.z * 1.9 + 1.1));
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// core/parts.ts sceneDistance와 같은 식: 부모 부품하고만 녹여 붙이고 나머지와는 min으로 합칩니다.
float mapBody(vec3 p) {
  float d = 1e9;
  // 방금 잰 부품 거리를 기억해 둡니다. 부모가 바로 앞 부품이면(손가락 마디, 팔다리 사슬) 다시 재지 않습니다.
  int lastI = -1;
  float lastD = 0.0;
  for (int i = 0; i < MAX_PARTS; i++) {
    if (i >= uCount) break;
    int o = i * STRIDE;
    vec4 b = uParts[o + 6];
    float k = uParts[o + 1].w;
    int par = int(uParts[o + 3].w);
    float lb = length(p - b.xyz) - b.w;
    if (par < 0) {
      if (lb > d + k) continue;
      float di = partDist(i, p);
      d = smin(d, di, k);
      lastI = i; lastD = di;
    } else {
      vec4 pb = uParts[par * STRIDE + 6];
      if (lb > d + k && length(p - pb.xyz) - pb.w > d + 0.25 * k) continue;
      float dp = par == lastI ? lastD : partDist(par, p);
      float di = partDist(i, p);
      d = min(d, smin(dp, di, k));
      lastI = i; lastD = di;
    }
  }
  if (d < 0.03) d += skin(p);
  return d;
}

// core/weights.ts와 같은 식: 가장 가까운 부품 기준으로 띠 폭 안의 부품이 몫을 나눕니다.
// 색도 같은 몫으로 섞습니다. (화면은 본 4개 자르기를 하지 않아 GLB와 아주 조금 다를 수 있습니다.)
vec4 bodyColorWeight(vec3 p) {
  float dmin = 1e9;
  for (int i = 0; i < MAX_PARTS; i++) {
    if (i >= uCount) break;
    vec4 b = uParts[i * STRIDE + 6];
    if (length(p - b.xyz) - b.w > dmin) continue;
    dmin = min(dmin, partDist(i, p));
  }
  vec3 c = vec3(0.0);
  float wsel = 0.0;
  float wsum = 0.0;
  vec4 wpar = vec4(0.0);
  vec4 wchi = vec4(0.0);
  for (int i = 0; i < MAX_PARTS; i++) {
    if (i >= uCount) break;
    int o = i * STRIDE;
    vec4 b = uParts[o + 6];
    float band = uParts[o + 2].w;
    if (length(p - b.xyz) - b.w - dmin >= band) continue;
    float share = 1.0 - smoothstep(0.0, band, partDist(i, p) - dmin);
    if (share <= 0.0) continue;
    c += share * uParts[o + 5].rgb;
    wsum += share;
    int bone = int(uParts[o + 5].w + 0.5);
    if (bone == uSelBone) wsel += share;
    for (int k = 0; k < 4; k++) {
      if (k >= uPlaneCount) break;
      vec4 ids = uPlanes[k * 3 + 2];
      if (bone == int(ids.x + 0.5)) wpar[k] += share;
      if (bone == int(ids.y + 0.5)) wchi[k] += share;
    }
  }
  // 경첩 관절: 부모·자식 몫의 합은 두고, 나누는 비율만 관절 면 기준으로 바꿉니다.
  for (int k = 0; k < 4; k++) {
    if (k >= uPlaneCount) break;
    vec4 cw = uPlanes[k * 3];
    vec3 nrm = uPlanes[k * 3 + 1].xyz;
    vec4 ids = uPlanes[k * 3 + 2];
    float tot = wpar[k] + wchi[k];
    if (tot <= 0.0) continue;
    float t = smoothstep(-cw.w, cw.w, dot(p - cw.xyz, nrm));
    if (uSelBone == int(ids.x + 0.5)) wsel += tot * (1.0 - t) - wpar[k];
    if (uSelBone == int(ids.y + 0.5)) wsel += tot * t - wchi[k];
  }
  return vec4(c / max(wsum, 1e-6), wsel / max(wsum, 1e-6));
}

vec3 heat(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 a = vec3(0.10, 0.12, 0.45);
  vec3 b = vec3(0.15, 0.65, 0.55);
  vec3 c = vec3(0.95, 0.85, 0.25);
  vec3 e = vec3(0.95, 0.25, 0.15);
  return t < 0.33 ? mix(a, b, t / 0.33) : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33) : mix(c, e, (t - 0.66) / 0.34);
}

vec2 sphereHit(vec3 ro, vec3 rd, vec4 s) {
  vec3 oc = ro - s.xyz;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - s.w * s.w;
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

vec3 normalAt(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0007;
  return normalize(e.xyy * mapBody(p + e.xyy) + e.yyx * mapBody(p + e.yyx) +
                   e.yxy * mapBody(p + e.yxy) + e.xxx * mapBody(p + e.xxx));
}

float softShadow(vec3 ro, vec3 rd, float tmax) {
  float res = 1.0;
  float t = 0.01;
  for (int i = 0; i < 40; i++) {
    float h = mapBody(ro + rd * t);
    res = min(res, 10.0 * h / t);
    t += clamp(h, 0.01, 0.15);
    if (res < 0.002 || t > tmax) break;
  }
  return clamp(res, 0.0, 1.0);
}

// 구간 [t0, t1]에서만 그림자를 찾습니다(바닥용).
float softShadowFrom(vec3 ro, vec3 rd, float t0, float t1) {
  float res = 1.0;
  float t = t0;
  for (int i = 0; i < 40; i++) {
    float h = mapBody(ro + rd * t);
    res = min(res, 10.0 * h / t);
    t += clamp(h, 0.01, 0.15);
    if (res < 0.002 || t > t1) break;
  }
  return clamp(res, 0.0, 1.0);
}

float ambientOcc(vec3 p, vec3 n) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 1; i <= 5; i++) {
    float h = 0.012 + 0.03 * float(i);
    occ += (h - mapBody(p + n * h)) * sca;
    sca *= 0.8;
  }
  return clamp(1.0 - 2.2 * occ, 0.0, 1.0);
}

// 얇은 곳일수록 빛이 비쳐 보이게 하는 가짜 피하산란. 안쪽으로 몇 번 거리를 재서 두께를 어림합니다.
float thinness(vec3 p, vec3 n) {
  float acc = 0.0;
  for (int i = 1; i <= 3; i++) {
    float h = 0.035 * float(i);
    acc += clamp(-mapBody(p - n * h) / h, 0.0, 1.0);
  }
  return 1.0 - acc / 3.0;
}

const vec3 LDIR = normalize(vec3(0.55, 0.9, 0.35));

vec3 sky(vec3 rd) {
  return mix(vec3(0.17, 0.16, 0.19), vec3(0.30, 0.31, 0.36), clamp(rd.y * 0.5 + 0.5, 0.0, 1.0));
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec3 ro = uCamPos;
  vec3 rd = normalize(uCamRot * vec3(uv, uFocal));

  float tFloor = rd.y < 0.0 ? -ro.y / rd.y : 1e9;
  float tHit = 1e9;
  vec2 tb = sphereHit(ro, rd, uBound);
  if (tb.y > 0.0) {
    float t = max(tb.x, 0.0);
    float tEnd = min(tb.y, tFloor);
    for (int i = 0; i < 128; i++) {
      vec3 p = ro + rd * t;
      float d = mapBody(p);
      if (d < 0.0004 * t) { tHit = t; break; }
      t += d;
      if (t > tEnd) break;
    }
  }

  vec3 col;
  if (tHit < 1e8) {
    vec3 p = ro + rd * tHit;
    vec3 n = normalAt(p);
    vec4 cw = bodyColorWeight(p);
    vec3 base = uViewMode == 1 ? heat(cw.a) : cw.rgb;
    float sh = softShadow(p + n * 0.003, LDIR, uBound.w * 2.0);
    float ao = ambientOcc(p, n);
    float ndl = dot(n, LDIR);
    float wrap = mix(0.25, 0.55, uJelly);
    float diff = clamp((ndl + wrap) / (1.0 + wrap), 0.0, 1.0) * mix(0.35, 1.0, sh);
    float thin = thinness(p, n);
    vec3 sssCol = base * vec3(1.15, 0.55, 0.45) + vec3(0.08, 0.02, 0.02);
    float back = clamp(dot(-n, LDIR) * 0.5 + 0.5, 0.0, 1.0);
    vec3 sss = sssCol * thin * (0.35 + 0.65 * back) * mix(0.35, 0.9, uJelly) * (uViewMode == 1 ? 0.0 : 1.0);
    vec3 h = normalize(LDIR - rd);
    float spec = pow(clamp(dot(n, h), 0.0, 1.0), mix(24.0, 90.0, uJelly)) * mix(0.12, 0.6, uJelly) * sh;
    float rim = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 3.0);
    vec3 amb = mix(vec3(0.20, 0.19, 0.24), vec3(0.34, 0.33, 0.30), n.y * 0.5 + 0.5);
    col = base * (diff * vec3(1.05, 0.98, 0.9) + amb * ao) + sss * ao + spec + rim * vec3(0.35, 0.4, 0.5) * ao;
  } else if (tFloor < 1e8) {
    vec3 p = ro + rd * tFloor;
    float sh = 1.0;
    float aoF = 1.0;
    if (length(p - uBound.xyz) < uBound.w * 2.5) {
      // 빛 쪽 광선이 몸을 감싸는 구에 닿지 않으면 그림자가 없으므로 건너뜁니다(바닥 대부분).
      vec2 sb = sphereHit(p, LDIR, uBound);
      if (sb.y > 0.0) sh = softShadowFrom(p + vec3(0.0, 0.002, 0.0), LDIR, max(0.01, sb.x), sb.y);
      float d = mapBody(p + vec3(0.0, 0.04, 0.0));
      aoF = clamp(0.45 + 0.55 * d / 0.12, 0.0, 1.0);
    }
    float grid = 0.0;
    vec2 g = abs(fract(p.xz * 2.0) - 0.5);
    grid = smoothstep(0.485, 0.5, max(g.x, g.y)) * 0.06;
    vec3 floorCol = vec3(0.36, 0.35, 0.34) + grid;
    col = floorCol * (0.45 + 0.55 * sh) * aoF;
    col = mix(col, sky(rd), clamp(tFloor / 18.0, 0.0, 1.0));
  } else {
    col = sky(rd);
  }
  col = col / (1.0 + col * 0.25);
  outColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}
`;
}

// 뼈대 겹쳐 그리기: 레이마칭과 같은 카메라 식으로 점을 화면에 투영합니다. 몸 위에 항상 보입니다.
export const OVERLAY_VERT = /* glsl */ `#version 300 es
in vec3 aPos;
in vec4 aColor;
uniform vec3 uCamPos;
uniform mat3 uCamRot;
uniform float uFocal;
uniform vec2 uRes;
uniform float uPointSize;
out vec4 vColor;
void main() {
  vec3 c = transpose(uCamRot) * (aPos - uCamPos);
  vColor = aColor;
  if (c.z <= 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 uv = c.xy / c.z * uFocal;
  gl_Position = vec4(uv.x * 2.0 * uRes.y / uRes.x, uv.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPointSize;
}
`;

export const OVERLAY_FRAG = /* glsl */ `#version 300 es
precision mediump float;
in vec4 vColor;
uniform int uRound;
out vec4 outColor;
void main() {
  if (uRound == 1 && length(gl_PointCoord - 0.5) > 0.5) discard;
  outColor = vColor;
}
`;
