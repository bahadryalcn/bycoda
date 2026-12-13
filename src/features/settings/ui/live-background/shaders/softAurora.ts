import { SCENE_COMMON } from "./common";

export const AURORA_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
uniform float uEnergy;
out vec4 outColor;
${SCENE_COMMON}
// One curtain: a luminous hem along an arching ribbon with fluted rays rising and fading
// above it. Smooth sinusoidal folds and striations keep every resolution band-free.
vec3 curtain(vec2 p, float base, float rise, float seed, float t, float swing, float fine) {
  float hem = base + swing * (
    0.062 * sin(p.x * 2.1 + t * 0.18 + seed) +
    0.034 * sin(p.x * 4.3 - t * 0.24 + seed * 1.7) +
    0.014 * sin(p.x * 8.4 + t * 0.31 + seed * 2.3)
  );
  float d = p.y - hem;
  // Rays converge gently toward the overhead zenith symmetrically from both flanks.
  float rx = p.x + clamp(p.x, -1.1, 1.1) * 0.22 * d + 0.055 * sin(p.x * 1.6 + t * 0.22 + seed);
  float rays = (0.5 + 0.5 * sin(rx * 68.0 + 1.9 * sin(rx * 11.0 + t * 0.25 + seed))) *
    (0.62 + 0.38 * sin(rx * 25.0 - t * 0.2 + seed * 1.3));
  float filaments = 0.84 + 0.16 * sin(rx * 136.0 + 1.4 * sin(rx * 19.0 - t * 0.22 + seed));
  rays = (0.45 + 0.55 * rays) * mix(1.0, filaments, fine);
  float sweep = (0.5 + 0.5 * sin(rx * 2.8 + t * 0.14 + seed)) *
    (0.65 + 0.35 * sin(rx * 6.4 - t * 0.19 + seed * 1.3));
  sweep = 0.42 + 0.58 * sweep;
  float above = exp(-max(d, 0.0) / rise) * smoothstep(-0.018, 0.024, d);
  float db = min(d, 0.0) / 0.032;
  float below = exp(-db * db);
  float body = max(above, below * 0.58) * rays * sweep;
  float de = d / 0.028;
  float edge = exp(-de * de) * (0.55 + 0.45 * rays) * sweep;
  float aura = exp(-abs(d) / 0.16) * sweep;
  return vec3(body, edge, aura);
}
void main() {
  vec2 res = max(uResolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / res;
  // Centered, isotropic coordinates preserve 1:1 proportions from square tiles to ultrawide panes.
  float unit = min(res.x, res.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * res) / unit;
  float aspect = res.x / res.y;
  float wide = smoothstep(1.05, 1.45, aspect);
  float fine = smoothstep(160.0, 440.0, unit);
  float t = uTime;
  float swing = 1.0 + 0.48 * uPresence + 0.55 * uEnergy;
  float riseScale = 1.0 + 0.16 * uPresence + 0.14 * uEnergy;
  // Bounded U-arch: low behind the center reading column, sweeping higher along both flanks.
  float ax = p.x / 0.56;
  float arch = 1.0 - exp(-ax * ax);
  vec3 near = curtain(p, -0.34 + 0.16 * arch, (0.34 + 0.14 * arch) * riseScale, 1.2, t * 1.1, swing, fine);
  vec3 mid = curtain(p, -0.11 + 0.25 * arch, (0.32 + 0.16 * arch) * riseScale, 3.7, t * 0.9, swing, fine);
  vec3 high = curtain(p, 0.11 + 0.18 * arch, (0.26 + 0.12 * arch) * riseScale, 5.9, t * 0.75, swing, fine);
  float highWeight = mix(0.46, 0.2 + 0.6 * arch, wide);
  float body = near.x * 0.82 + mid.x * 0.72 + high.x * highWeight * 0.62;
  float hem = near.y * 1.05 + mid.y * 0.85 + high.y * highWeight * 0.65;
  float aura = near.z * 0.075 + mid.z * 0.06 + high.z * highWeight * 0.045;
  // Slow luminance wave balanced across both flanks at rest and drifting smoothly while active.
  float drift = 0.84 - 0.16 * cos(p.x * 3.6 - t * 0.15);
  float dark = sceneDark();
  float gain = 0.84 + 0.2 * uPresence + 0.08 * uEnergy;
  float density = 1.0 - exp(-((body + hem * 0.78) * drift + aura) * 2.35);
  // Keep the top border softly feathered and calm the upper reading column on wide panes.
  float cx = abs(p.x) / 0.46;
  float centerMask = exp(-cx * cx * cx);
  float sky = (1.0 - 0.18 * smoothstep(0.84, 1.0, uv.y)) *
    (1.0 - 0.4 * wide * centerMask * smoothstep(0.42, 0.9, uv.y));
  float alpha = density * mix(0.72, 0.94, dark) * readingCalm(uv) * sky * gain;
  alpha = clamp(alpha + sceneDither() / 255.0, 0.0, 1.0);
  float lift = clamp(hem * 0.88 + (near.x + mid.x) * 0.12, 0.0, 1.0);
  vec3 color = mix(mix(uAccent, uContent, 0.24 + 0.28 * lift), sceneTone(0.05 + 0.75 * lift), dark);
  outColor = vec4(color * alpha, alpha);
}`;
