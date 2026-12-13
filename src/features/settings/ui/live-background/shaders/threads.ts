import { SCENE_COMMON, THREAD_COUNT } from "./common";

export const THREAD_VERTEX = `#version 300 es
precision highp float;
in vec2 aPoint;
uniform vec2 uResolution;
uniform float uTime;
uniform float uPresence;
uniform float uEnergy;
out float vEdge;
out float vCore;
out float vHalo;
out float vDepth;
out float vAlong;
out float vSpread;
out float vWorldX;
float Perlin2D(vec2 P) {
  vec2 Pi = floor(P);
  vec4 Pf_Pfmin1 = P.xyxy - vec4(Pi, Pi + 1.0);
  vec4 Pt = vec4(Pi.xy, Pi.xy + 1.0);
  Pt = Pt - floor(Pt * (1.0 / 71.0)) * 71.0;
  Pt += vec2(26.0, 161.0).xyxy;
  Pt *= Pt;
  Pt = Pt.xzxz * Pt.yyww;
  vec4 hash_x = fract(Pt * (1.0 / 951.135664));
  vec4 hash_y = fract(Pt * (1.0 / 642.949883));
  vec4 grad_x = hash_x - 0.49999;
  vec4 grad_y = hash_y - 0.49999;
  vec4 results = inversesqrt(grad_x * grad_x + grad_y * grad_y) *
    (grad_x * Pf_Pfmin1.xzxz + grad_y * Pf_Pfmin1.yyww);
  results *= 1.4142135623730950;
  vec2 blend = Pf_Pfmin1.xy * Pf_Pfmin1.xy * Pf_Pfmin1.xy *
    (Pf_Pfmin1.xy * (Pf_Pfmin1.xy * 6.0 - 15.0) + 10.0);
  vec4 blend2 = vec4(blend, vec2(1.0 - blend));
  return dot(results, blend2.zxzx * blend2.wwyy);
}
float threadHash(float n) {
  return fract(sin(n * 91.3458) * 47453.5453);
}
// Isotropic Perlin thread displacement: 1:1 curvature across all aspect ratios,
// weaving through a soft center waist and fanning richly across both sides.
vec2 threadPoint(float wx, float perc, float depth, float t, float unit, out float fan) {
  float waist = wx + (perc - 0.5) * 0.28;
  fan = smoothstep(0.05, 0.95, abs(waist));
  float amplitude = mix(0.44, 1.0, fan);
  float u = wx * 0.78 + 0.5;
  float n = mix(
    Perlin2D(vec2(t * 2.5, (u + perc) * 2.5)),
    Perlin2D(vec2(t * 3.5, (u + t) * 3.5)) / 1.5,
    0.18 + 0.14 * fan
  );
  float spread = (perc - 0.5) * mix(0.36, 0.72, fan);
  float wy = spread +
    n * amplitude * (0.24 + 0.08 * depth + 0.1 * uPresence + 0.06 * uEnergy);
  float angle = 0.11;
  float c = cos(angle);
  float s = sin(angle);
  return vec2(wx * c - wy * s, wx * s + wy * c) * unit;
}
void main() {
  float id = float(gl_InstanceID);
  float perc = id / ${THREAD_COUNT.toFixed(1)};
  // Each thread keeps a stable depth: near threads are brighter, crisper and wider.
  float depth = pow(threadHash(id + 3.0), 1.4);
  float unit = max(1.0, min(uResolution.x, uResolution.y));
  vec2 view = uResolution / unit;
  // Span past both rotated edges so strands enter and leave cleanly on every aspect.
  float halfSpan = 0.56 * view.x + 0.16 * view.y;
  float x = aPoint.x;
  float wx = (x * 2.0 - 1.0) * halfSpan;
  float t = uTime / 10.0;
  float fan = 0.0;
  float fanPrev = 0.0;
  float fanNext = 0.0;
  vec2 p0 = threadPoint(wx, perc, depth, t, unit, fan);
  float stepW = 0.003;
  vec2 pPrev = threadPoint(wx - stepW, perc, depth, t, unit, fanPrev);
  vec2 pNext = threadPoint(wx + stepW, perc, depth, t, unit, fanNext);
  vec2 dir = pNext - pPrev;
  float dirLen = length(dir);
  vec2 tangent = dirLen > 1e-5 ? dir / dirLen : vec2(1.0, 0.0);
  vec2 normal = vec2(-tangent.y, tangent.x);
  // Scale stroke width with viewport size so 120px tiles stay crisp and desktop stays refined.
  float coreScale = mix(0.62, 1.15, clamp((unit - 120.0) / 960.0, 0.0, 1.0));
  float haloScale = clamp(unit / 850.0, 0.26, 1.3);
  float core = mix(0.36, 0.96, depth) * coreScale * (1.0 + 0.25 * uPresence + 0.15 * uEnergy);
  float halo = mix(2.5, 7.0, depth) * haloScale;
  float extent = max(core + halo, core + 0.75);
  vec2 position = p0 + normal * aPoint.y * extent;
  gl_Position = vec4(position / (uResolution * 0.5), 0.0, 1.0);
  vEdge = aPoint.y * extent;
  vCore = core;
  vHalo = halo;
  vDepth = depth;
  vAlong = x;
  vSpread = fan;
  vWorldX = wx;
}`;

export const THREAD_FRAGMENT = `#version 300 es
precision highp float;
in float vEdge;
in float vCore;
in float vHalo;
in float vDepth;
in float vAlong;
in float vSpread;
in float vWorldX;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
uniform float uEnergy;
out vec4 outColor;
${SCENE_COMMON}
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  float d = abs(vEdge);
  // An analytic one-pixel edge keeps the hairline crisp without MSAA.
  float core = 1.0 - smoothstep(vCore - 0.55, vCore + 0.65, d);
  float haloSpan = max(vHalo, 1e-3);
  float halo = exp(-d * d / (haloSpan * haloSpan * 0.3));
  // Fade only in the off-screen overshoot so left and right edges stay richly populated.
  float ends = smoothstep(0.0, 0.06, vAlong) * (1.0 - smoothstep(0.94, 1.0, vAlong));
  // A slow glint drifts isotropically along the threads and quickens while a reply streams.
  float glint = 0.5 + 0.5 * sin(vWorldX * 4.8 - uTime * (0.55 + 0.6 * uPresence) + vDepth * 11.0);
  glint = pow(glint, 3.0) * (0.25 + 0.35 * uPresence + 0.2 * uEnergy);
  float dark = sceneDark();
  float near = mix(0.34, 1.0, vDepth);
  float haloWeight = mix(0.14, 0.20, dark) + mix(0.14, 0.22, dark) * vDepth + 0.08 * uPresence;
  float body = core * (0.86 + glint) + halo * haloWeight;
  // Slightly soften the tighter center waist while keeping both left and right fans luminous.
  float density = mix(0.62, 1.0, vSpread);
  // Keep busy hairlines extra calm in the upper reading column on wide panes only.
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float wide = smoothstep(1.05, 1.45, aspect);
  float column = exp(-pow(abs(uv.x - 0.5) / 0.28, 3.0)) * wide;
  float lift = 1.0 - 0.35 * smoothstep(0.45, 0.95, uv.y) * column;
  float alpha = clamp(body * near * ends * density, 0.0, 1.0) * readingCalm(uv) * lift *
    (0.86 + 0.14 * uPresence);
  // Ink threads on a light surface stop short of full content contrast.
  float ink = mix(0.72, 1.0, dark);
  vec3 color = sceneTone((0.2 + 0.55 * vDepth * core + glint * core) * ink);
  outColor = vec4(color * alpha, alpha);
}`;
