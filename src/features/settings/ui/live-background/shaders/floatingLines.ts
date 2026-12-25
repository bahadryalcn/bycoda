import { SCENE_COMMON } from "./common";

const RIBBONS = 3;
const RIBBON_LINES = 7;
/** Each ribbon is one satin face followed by its lines, drawn back to front. */
export const FLOATING_INSTANCES = RIBBONS * (RIBBON_LINES + 1);

export const FLOATING_LINES_VERTEX = `#version 300 es
precision highp float;
in vec2 aPoint;
uniform vec2 uResolution;
uniform float uTime;
out float vEdge;
out float vCore;
out float vWeight;
out float vGlint;
void main() {
  float layer = float(gl_InstanceID / ${RIBBON_LINES + 1});
  int part = gl_InstanceID % ${RIBBON_LINES + 1};
  // Farther ribbons are smaller, dimmer and slower.
  float depth = layer * 0.5;
  float scale = mix(0.68, 1.0, depth);
  float seed = layer * 2.17;
  float ref = max(1.0, sqrt(min(uResolution.x, uResolution.y) * uResolution.y));
  // Overshoot the pane so the ends never show.
  float px = (aPoint.x * 2.0 - 1.0) * (0.5 * uResolution.x / ref + 0.02);
  float x = px / scale;
  bool middle = layer == 1.0;
  float tilt = middle ? -0.18 : mix(0.11, 0.15, depth);
  float arch = middle ? 0.025 : mix(0.05, 0.06, depth);
  float amp = mix(0.06, 0.09, depth);
  float lean = tanh(px * 1.1);
  float hollow = exp(-px * px * 1.6);
  // Whole hundredths keep the wrapped clock seamless.
  float drift = uTime * (0.10 + 0.02 * layer);
  float w1 = x * 1.6 + drift + seed;
  float w2 = x * 3.1 - drift + seed * 1.7;
  float twist = x * 2.0 + drift + seed * 1.3 + 0.9;
  float width = mix(0.055, 0.092, depth) * scale;
  float halfWidth = width * cos(twist);
  float y = mix(0.14, -0.13, depth) + lean * tilt + (1.0 - hollow) * arch +
    amp * scale * (sin(w1) + 0.42 * sin(w2));
  float g = 0.5 + 0.5 * cos(px * 2.2 - uTime * 0.5 + seed);
  vGlint = g * g * g * g;
  float weight = mix(0.5, 1.0, depth);
  vec2 offset;
  if (part == 0) {
    // A faint satin face gives the ribbon a body.
    vCore = -1.0;
    vEdge = 0.0;
    vWeight = 0.07 * weight;
    offset = vec2(0.0, halfWidth * aPoint.y * ref);
  } else {
    float s = float(part - 1) / ${((RIBBON_LINES - 1) / 2).toFixed(1)} - 1.0;
    y += halfWidth * s;
    float slope = 1.1 * (1.0 - lean * lean) * tilt + 3.2 * px * hollow * arch +
      amp * (1.6 * cos(w1) + 1.302 * cos(w2)) - 2.0 * width / scale * sin(twist) * s;
    float core = mix(0.45, 0.8, depth) * mix(0.8, 1.15, smoothstep(120.0, 900.0, ref));
    float extent = core + 1.5;
    // Where the ribbon turns edge-on its lines overlap; they fade together into one soft strand.
    float gap = abs(halfWidth) * ref / ${((RIBBON_LINES - 1) / 2).toFixed(1)};
    vCore = core;
    vEdge = aPoint.y * extent;
    vWeight = weight * mix(0.6, 1.0, abs(s)) * mix(0.16, 0.66, smoothstep(0.0, 6.0, gap));
    offset = normalize(vec2(-slope, 1.0)) * vEdge;
  }
  gl_Position = vec4((vec2(px, y) * ref + offset) / (uResolution * 0.5), 0.0, 1.0);
}`;

export const FLOATING_LINES_FRAGMENT = `#version 300 es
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
  // The face has no core; a line has a wide analytic edge that crosses pixel rows smoothly.
  float line = vCore < 0.0 ? 0.0 : 1.0 - smoothstep(max(vCore - 0.9, 0.0), vCore + 1.0, abs(vEdge));
  float gleam = vGlint * uPresence;
  float alpha = (vCore < 0.0 ? 1.0 : line) * vWeight * (0.86 + 0.14 * uPresence + 0.4 * gleam) *
    readingCalm(gl_FragCoord.xy / uResolution);
  vec3 color = sceneTone(0.14 + line * (0.3 * vWeight + 0.4 * gleam));
  outColor = vec4(color * alpha, alpha);
}`;
