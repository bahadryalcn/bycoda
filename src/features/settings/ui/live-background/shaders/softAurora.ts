import { SCENE_COMMON } from "./common";

export const AURORA_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
out vec4 outColor;
${SCENE_COMMON}
// One curtain: a soft hem along an arching ribbon with light rising and fading above it.
// Only broad pleats shape it; narrow rays read as streaks behind text.
vec2 curtain(vec2 p, float base, float rise, float seed, float t) {
  float hem = base + 0.07 * sin(p.x * 2.1 + t * 0.14 + seed) + 0.035 * sin(p.x * 5.3 - t * 0.18 + seed * 1.7);
  float d = p.y - hem;
  // Pleats lean toward the zenith, so both flanks converge overhead.
  float rx = p.x * (1.0 + 0.2 * d);
  float pleat = 0.72 + 0.28 * sin(rx * 15.0 + 1.6 * sin(rx * 3.7 + t * 0.12 + seed) + seed * 2.0);
  float sweep = 0.7 + 0.3 * sin(rx * 2.6 + t * 0.1 + seed);
  float above = smoothstep(-0.08, 0.08, d) * exp(-max(d, 0.0) / rise);
  float e = (d - 0.02) / 0.05;
  return vec2(above * pleat, exp(-e * e)) * sweep;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  // Isotropic centred coordinates keep the arch in proportion from tiles to ultrawide panes.
  vec2 p = (gl_FragCoord.xy - 0.5 * uResolution) / max(1.0, min(uResolution.x, uResolution.y));
  float t = uTime;
  // Low behind the reading column, sweeping higher along both flanks.
  float arch = 1.0 - exp(-p.x * p.x * 3.2);
  vec2 near = curtain(p, -0.38 + 0.12 * arch, 0.26 + 0.1 * arch, 4.4, t);
  vec2 mid = curtain(p, -0.2 + 0.28 * arch, 0.26 + 0.1 * arch, 2.6, t);
  vec2 high = curtain(p, 0.08 + 0.2 * arch, 0.2, 5.9, t) * (0.25 + 0.4 * arch);
  float body = near.x * 0.8 + mid.x * 0.7 + high.x * 0.6;
  float hem = near.y + mid.y * 0.8 + high.y * 0.5;
  // While a reply streams, a wide brightening drifts sideways through the curtains.
  float g = 0.5 + 0.5 * cos(p.x * 2.6 - t * 0.4);
  float gleam = g * g * g * uPresence;
  float light = (body * 0.6 + hem * 0.16) * (0.86 + 0.1 * uPresence + 0.3 * gleam);
  float sky = 1.0 - 0.6 * smoothstep(0.7, 1.0, uv.y);
  float alpha = (1.0 - exp(-light)) * sky * readingCalm(uv);
  vec3 color = sceneTone(0.04 + 0.34 * hem + 0.12 * gleam);
  outColor = softOutput(color, alpha);
}`;
