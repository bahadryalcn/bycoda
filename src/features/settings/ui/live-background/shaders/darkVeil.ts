import { SCENE_COMMON } from "./common";

export const DARK_VEIL_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
out vec4 outColor;
${SCENE_COMMON}
const int SHEETS = 3;
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  float aspect = uResolution.x / max(1.0, uResolution.y);
  // x spans -1..1 at every aspect so the opening always frames the reading column.
  vec2 p = uv * 2.0 - 1.0;
  float t = uTime;
  // Sheer curtains parted to both sides. The rounded |x| has no crease on the axis, and a soft
  // side value gives left and right their own fall instead of a mirror image.
  float side = tanh(p.x * 5.0);
  float m = sqrt(p.x * p.x + 0.004);
  float folds = mix(12.0, 21.0, smoothstep(0.6, 1.8, aspect));
  float density = 0.0;
  float hem = 0.0;
  for (int i = 0; i < SHEETS; i++) {
    float k = float(i);
    float seed = k * 2.1 + side * 0.9;
    // Each sheet falls inward at the top, is drawn back below the middle and spills at the floor.
    float tie = p.y + 0.42 - 0.16 * k - 0.2 * side;
    float drawn = exp(-tie * tie * 1.7);
    float inner = 0.3 + 0.16 * k + (0.25 - 0.06 * k) * drawn - 0.07 * p.y +
      0.03 * sin(p.y * 2.3 + t * 0.14 + seed) + 0.03 * side;
    float d = m - inner;
    float sheet = smoothstep(-0.03, 0.1, d);
    // Gathered cloth: folds tighten where the sheet is tied and loosen above and below.
    float gather = 1.0 + 0.5 * drawn;
    float fold = 0.5 + 0.5 * sin(d * folds * gather + 1.1 * sin(p.y * 1.4 + seed - t * 0.1) + seed);
    density += sheet * (0.12 + 0.88 * fold * fold) * exp(-max(d, 0.0) * 0.9);
    float e = (d - 0.035) / 0.035;
    hem += exp(-e * e) * (0.5 + 0.5 * drawn);
  }
  // While a reply streams, light climbs slowly through the cloth.
  float g = 0.5 + 0.5 * cos(p.y * 2.2 - t * 0.5 + side * 0.6);
  float gleam = g * g * g * uPresence;
  float fall = 1.0 - 0.28 * smoothstep(-0.7, 0.9, p.y);
  float dark = sceneDark();
  float light = (density * 0.17 + hem * 0.1) * (0.9 + 0.35 * gleam);
  float alpha = light * fall * mix(1.0, 1.15, dark) * readingCalm(uv) * (0.88 + 0.12 * uPresence);
  vec3 color = sceneTone(0.06 + 0.22 * hem + 0.15 * gleam);
  outColor = softOutput(color, alpha);
}`;
