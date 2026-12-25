import { SCENE_COMMON } from "./common";

export const THREAD_COUNT = 36;

export const THREAD_VERTEX = `#version 300 es
precision highp float;
in vec2 aPoint;
uniform vec2 uResolution;
uniform float uTime;
out float vEdge;
out float vCore;
out float vWeight;
out float vGlint;
float threadHash(float n) {
  return fract(sin(n * 91.3458) * 47453.5453);
}
// One loose skein: threads gather behind the reading column and fan toward both edges. The offset
// v enters every term smoothly, so neighbours travel together instead of crossing at random.
// Returns the height and, in y, how fast it changes from thread to thread.
vec2 threadHeight(float x, float reach, float v, float t) {
  float fan = 0.14 + 0.6 * smoothstep(0.05, 1.0, abs(x / reach));
  float a = x * 2.6 + v * 3.2 - t * 0.16 + 0.6;
  float b = x * 4.3 - v * 4.4 + t * 0.2 + 2.0;
  float spine = -0.05 + 0.15 * tanh(x * 1.3) + 0.03 * sin(x * 1.7 + t * 0.11);
  return vec2(spine + v * fan + 0.085 * sin(a) + 0.034 * sin(b),
              fan + 0.272 * cos(a) - 0.15 * cos(b));
}
void main() {
  float id = float(gl_InstanceID);
  float v = (id + 0.5) / ${THREAD_COUNT.toFixed(1)} - 0.5;
  float unit = max(1.0, min(uResolution.x, uResolution.y));
  // Overshoot the pane so the ends never show.
  float reach = 0.5 * uResolution.x / unit + 0.02;
  float x = (aPoint.x * 2.0 - 1.0) * reach;
  vec2 here = threadHeight(x, reach, v, uTime);
  float dx = 0.004;
  float slope = (threadHeight(x + dx, reach, v, uTime).x - here.x) / dx;
  vec2 normal = normalize(vec2(-slope, 1.0));
  float depth = threadHash(id + 3.0);
  float core = mix(0.45, 0.75, depth) * mix(0.8, 1.2, smoothstep(120.0, 1000.0, unit));
  float extent = core + 1.5;
  gl_Position = vec4((vec2(x, here.x) * unit + normal * aPoint.y * extent) / (uResolution * 0.5), 0.0, 1.0);
  vEdge = aPoint.y * extent;
  vCore = core;
  // Where the skein folds over itself, threads fade so the crossing does not become a bright rope.
  float gap = abs(here.y) * unit / ${THREAD_COUNT.toFixed(1)};
  float crowd = mix(0.28, 1.0, smoothstep(0.5, 9.0, gap));
  // Small tiles keep every third thread; more would close up into a grey patch.
  float kept = mod(id, 3.0) < 0.5 ? 1.0 : smoothstep(150.0, 420.0, unit);
  vWeight = mix(0.4, 0.95, depth * depth) * crowd * kept;
  // A broad gleam that travels along the skein while a reply streams.
  float g = 0.5 + 0.5 * cos(x * 2.4 - uTime * 0.5 + v * 1.8);
  vGlint = g * g * g * g;
}`;

export const THREAD_FRAGMENT = `#version 300 es
precision highp float;
in float vEdge;
in float vCore;
in float vWeight;
in float vGlint;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uPresence;
out vec4 outColor;
${SCENE_COMMON}
void main() {
  // A wide analytic edge lets a hairline cross pixel rows without shimmering.
  float line = 1.0 - smoothstep(max(vCore - 0.9, 0.0), vCore + 1.0, abs(vEdge));
  float gleam = vGlint * uPresence;
  float alpha = line * vWeight * (0.62 + 0.1 * uPresence + 0.28 * gleam) *
    readingCalm(gl_FragCoord.xy / uResolution);
  vec3 color = sceneTone(0.12 + 0.2 * vWeight + 0.45 * gleam);
  outColor = vec4(color * alpha, alpha);
}`;
