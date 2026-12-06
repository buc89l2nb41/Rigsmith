// 클레이·젤리 레이마칭 셰이더. 부품 SDF와 smooth-min 식은 src/core/parts.ts와 같습니다.
// 부품 하나는 vec4 7개로 올립니다.
//  0: 위치.xyz, 모양 번호   1~3: 월드→로컬 회전 행(R^T 행), 1.w = k, 2.w = 웨이트 띠 폭, 3.w = 부모 부품 번호(-1 없음)
//  4: 크기                  5: 색.rgb, 본 번호             6: 감싸는 구 중심.xyz, 반지름
// 윤곽 껍질(모양 4)은 크기 칸에 [uExtra 시작, 점 수, 각짐, 홈 깊이]를 두고, uExtra에 [줄 시작, 줄 끝, 가로 홈 1, 2]와 점 [y, 반폭, 위, 아래]를 둡니다.

export const PART_STRIDE = 7;
export const MAX_EXTRA = 80;
/** 색 칸 w = 본 번호 + PATTERN_PTR × (무늬 uExtra 번호 + 1). 무늬가 없으면 본 번호만 */
export const PATTERN_PTR = 4096;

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
uniform vec4 uExtra[${MAX_EXTRA}];
uniform int uCount;
#define ZERO min(uCount, 0)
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

// core/profile.ts sdProfile과 같은 식
vec4 profSection(int o, int n, float y) {
  int i = 0;
  for (int k = 0; k < 6; k++) { if (k >= n - 2 || y <= uExtra[o + k + 1].x) break; i = k + 1; }
  vec4 p0 = uExtra[o + i], p1 = uExtra[o + i + 1];
  vec4 pa = uExtra[o + max(0, i - 1)], pb = uExtra[o + min(n - 1, i + 2)];
  float h = p1.x - p0.x;
  float u = clamp((y - p0.x) / h, 0.0, 1.0);
  vec3 m0 = (p1.yzw - pa.yzw) / (p1.x - pa.x) * h;
  vec3 m1 = (pb.yzw - p0.yzw) / (pb.x - p0.x) * h;
  float u2 = u * u, u3 = u2 * u;
  vec3 v = (2.0 * u3 - 3.0 * u2 + 1.0) * p0.yzw + (u3 - 2.0 * u2 + u) * m0 + (-2.0 * u3 + 3.0 * u2) * p1.yzw + (u3 - u2) * m1;
  vec3 dv = ((6.0 * u2 - 6.0 * u) * p0.yzw + (3.0 * u2 - 4.0 * u + 1.0) * m0 + (-6.0 * u2 + 6.0 * u) * p1.yzw + (3.0 * u2 - 2.0 * u) * m1) / h;
  float w = max(0.001, v.x);
  float t = v.y, b = v.z;
  if (t + b < 0.002) { float mm = (t - b) * 0.5; t = mm + 0.001; b = -mm + 0.001; }
  float slope = max(abs(dv.x), max(abs(dv.y), abs(dv.z)));
  return vec4(w, t, b, slope);
}

float sdProfile(vec3 q, vec4 s) {
  int h0 = int(s.x);
  int n = int(s.y);
  int o = h0 + 1;
  float yA = uExtra[o].x, yB = uExtra[o + n - 1].x;
  vec4 c = profSection(o, n, clamp(q.y, yA, yB));
  float ex = 2.0 + 6.0 * clamp(s.z, 0.0, 1.0);
  // 단면 가운데 높이(아래 0 ~ 위 1)는 점 수의 소수 부분에 담겨 옵니다(raymarch.ts).
  float zc = -c.z + fract(s.y) * (c.y + c.z);
  float hh = q.z > zc ? c.y - zc : zc + c.z;
  float u = abs(q.x) / c.x, v = abs(q.z - zc) / hh;
  float r = pow(pow(u, ex) + pow(v, ex), 1.0 / ex);
  float d2;
  if (r <= 1.0) d2 = (r - 1.0) * min(c.x, min(c.y - zc, zc + c.z));
  else {
    float gu = pow(u / r, ex - 1.0) / c.x, gv = pow(v / r, ex - 1.0) / hh;
    d2 = 0.9 * (r - 1.0) / max(length(vec2(gu, gv)), 1e-9);
  }
  d2 /= sqrt(1.0 + c.w * c.w);
  float dy = max(yA - q.y, q.y - yB);
  float d = (d2 > 0.0 && dy > 0.0) ? length(vec2(d2, dy)) : max(d2, dy);
  float depth = s.w;
  if (depth > 0.0 && abs(d) < depth * 6.0) {
    vec4 g4 = uExtra[h0];
    float wid = depth * 4.0;
    float g = 0.0;
    if (q.y >= g4.x && q.y <= g4.y && q.z > zc) g = max(g, 1.0 - (q.x / wid) * (q.x / wid));
    g = max(g, 1.0 - ((q.y - g4.z) / wid) * ((q.y - g4.z) / wid));
    g = max(g, 1.0 - ((q.y - g4.w) / wid) * ((q.y - g4.w) / wid));
    if (g > 0.0) d += depth * g * (1.0 - abs(d) / (depth * 6.0));
  }
  return d;
}

// core/profile.ts profileGroove와 같은 식(홈 자리 몫)
float profGroove(vec3 q, vec4 s) {
  int h0 = int(s.x);
  int n = int(s.y);
  int o = h0 + 1;
  vec4 c = profSection(o, n, clamp(q.y, uExtra[o].x, uExtra[o + n - 1].x));
  float zc = -c.z + fract(s.y) * (c.y + c.z);
  float wid = max(s.w * 4.0, 0.003);
  vec4 g4 = uExtra[h0];
  float g = 0.0;
  if (q.y >= g4.x && q.y <= g4.y && q.z > zc) g = max(g, 1.0 - (q.x / wid) * (q.x / wid));
  g = max(g, 1.0 - ((q.y - g4.z) / wid) * ((q.y - g4.z) / wid));
  g = max(g, 1.0 - ((q.y - g4.w) / wid) * ((q.y - g4.w) / wid));
  return g;
}

float sdShape(int type, vec3 q, vec4 s) {
  if (type == 0) { q.y -= clamp(q.y, 0.0, s.x); return length(q) - s.y; }
  if (type == 1) {
    float k0 = length(q / s.xyz);
    float k1 = length(q / (s.xyz * s.xyz));
    return k0 * (k0 - 1.0) / max(k1, 1e-9);
  }
  if (type == 2) return sdRoundCone(q, s.y, s.z, s.x);
  if (type == 4) return sdProfile(q, s);
  vec3 w = abs(q) - s.xyz + s.w;
  return length(max(w, 0.0)) + min(max(w.x, max(w.y, w.z)), 0.0) - s.w;
}

float partDist(int i, vec3 p) {
  int o = i * STRIDE;
  vec3 d = p - uParts[o].xyz;
  vec3 q = vec3(dot(uParts[o + 1].xyz, d), dot(uParts[o + 2].xyz, d), dot(uParts[o + 3].xyz, d));
  return sdShape(int(uParts[o].w), q, uParts[o + 4]);
}

// core/pattern.ts patternFactor와 같은 식. 부품 i의 색(무늬가 있으면 둘째 색을 섞음)
vec3 partColor(int i, vec3 p) {
  int o = i * STRIDE;
  vec4 cw = uParts[o + 5];
  int ptr = int(cw.w + 0.5) / ${PATTERN_PTR} - 1;
  if (ptr < 0) return cw.rgb;
  vec4 pa = uExtra[ptr], pb = uExtra[ptr + 1];
  vec3 d = p - uParts[o].xyz;
  vec3 q = vec3(dot(uParts[o + 1].xyz, d), dot(uParts[o + 2].xyz, d), dot(uParts[o + 3].xyz, d));
  int kind = int(pa.w + 0.5);
  float amount = clamp(pb.z, 0.0, 1.0);
  float sz = max(pb.x, 1e-4);
  float f = 0.0;
  if (kind == 1) f = smoothstep(1.0 - amount - 0.04, 1.0 - amount + 0.04, 0.5 + 0.5 * sin(6.2831853 * q.y / sz));
  else if (kind == 2) f = smoothstep(1.0 - amount - 0.04, 1.0 - amount + 0.04, 0.5 + 0.5 * sin(max(1.0, pb.y) * atan(q.z, q.x)));
  else if (kind == 3) {
    float k = 6.2831853 / sz;
    float v = sin(k * q.x + 1.7 * sin(0.7 * k * q.y)) * sin(k * q.y + 1.3) * sin(1.1 * k * q.z + 0.4 + 1.3 * sin(0.6 * k * q.x));
    float th = 0.6 - 0.6 * amount;
    f = smoothstep(th - 0.03, th + 0.03, v);
  } else if (kind == 4) f = profGroove(q, uParts[o + 4]);
  return mix(cw.rgb, pa.rgb, f);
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
    } else {
      vec4 pb = uParts[par * STRIDE + 6];
      if (lb > d + k && length(p - pb.xyz) - pb.w > d + 0.25 * k) continue;
    }
    // partDist를 부르는 곳을 하나로 모읍니다(셰이더 번역기가 함수를 부르는 곳마다 펼쳐 링크가 길어지므로).
    // j = 0: 부모 부품(앞에서 잰 값이 없을 때만), j = 1: 이 부품
    float dp = lastD, di = 0.0;
    int j0 = (par >= 0 && par != lastI) ? 0 : 1;
    for (int j = j0 + ZERO; j < 2; j++) {
      float v = partDist(j == 0 ? par : i, p);
      if (j == 0) dp = v; else di = v;
    }
    d = par < 0 ? smin(d, di, k) : min(d, smin(dp, di, k));
    lastI = i; lastD = di;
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
    c += share * partColor(i, p);
    wsum += share;
    int bone = int(mod(uParts[o + 5].w + 0.5, ${PATTERN_PTR}.0));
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
  // 네 점 사면체 차분. 반복문으로 써서 mapBody가 한 번만 펼쳐지게 합니다(ZERO는 번역기가 반복을 풀지 못하게 하는 0).
  vec3 n = vec3(0.0);
  for (int i = ZERO; i < 4; i++) {
    vec3 e = 0.5773 * (2.0 * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.0);
    n += e * mapBody(p + e * 0.0007 * 1.7320508);
  }
  return normalize(n);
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
