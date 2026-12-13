import { SCENE_COMMON } from "./common";

export const FLOATING_LINES_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
uniform float uEnergy;
out vec4 outColor;
${SCENE_COMMON}
const int RIBBON_LINES = 7;
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  float ref = max(1.0, sqrt(min(uResolution.x, uResolution.y) * uResolution.y));
  vec2 p = (gl_FragCoord.xy - 0.5 * uResolution) / ref;
  float px = 1.0 / ref;
  float resMix = clamp((ref - 120.0) / 800.0, 0.0, 1.0);
  float t = uTime;
  float swell = 1.0 + 0.28 * uPresence + 0.36 * uEnergy;
  float ink = 1.0 - sceneDark();
  float sCurve = tanh(p.x * 1.1);
  float flank = 1.0 - exp(-p.x * p.x * 1.6);
  float cover = 0.0;
  vec3 colorSum = vec3(0.0);
  // Back to front: farther ribbons are smaller, dimmer, softer and slower.
  for (int f = 0; f < 3; f++) {
    float depth = float(f) / 2.0;
    float scale = mix(0.68, 1.0, depth);
    float speed = mix(0.55, 1.0, depth);
    float seed = float(f) * 2.17;
    float x = p.x / scale;
    float anchor = mix(0.14, -0.13, depth);
    float tilt = f == 1 ? -0.18 : mix(0.11, 0.15, depth);
    float arch = f == 1 ? 0.025 : mix(0.05, 0.06, depth);
    float base = anchor + sCurve * tilt + flank * arch;
    float amp = mix(0.06, 0.09, depth) * swell;
    float wave = amp * sin(x * 1.6 + t * 0.32 * speed + seed) +
      amp * 0.42 * sin(x * 3.1 - t * 0.21 * speed + seed * 1.7);
    float centerY = base + wave * scale;
    float twist = x * 2.0 + t * 0.18 * speed + seed * 1.3;
    float halfWidth = mix(0.055, 0.092, depth) * scale * cos(twist);
    // Lines bunch up where the ribbon turns edge-on; that fold catches the light.
    float fold = 1.0 - abs(cos(twist));
    float coreWidth = mix(0.38, 0.78, depth) * mix(0.85, 1.15, resMix);
    float softness = mix(4.2, 2.1, depth) * mix(0.65, 1.15, resMix);
    float weight = mix(0.62, 1.0, depth);
    float inside = abs(p.y - centerY);
    float span = abs(halfWidth);
    float face = 1.0 - smoothstep(span - 1.5 * px, span + 1.5 * px, inside);
    // A faint satin face between the edges plus a wide glow give each ribbon body.
    float across = clamp(1.0 - inside / max(span, px), 0.0, 1.0);
    float surface = face * (0.07 + 0.26 * fold) * (0.55 + 0.45 * across) * weight;
    surface += exp(-inside / mix(0.055, 0.095, depth)) * 0.1 * weight;
    surface = min(surface, 0.6);
    vec3 surfaceTint = sceneTone(0.1 + 0.2 * ink + 0.45 * fold);
    colorSum = surfaceTint * surface + colorSum * (1.0 - surface);
    cover = surface + cover * (1.0 - surface);
    for (int i = 0; i < RIBBON_LINES; i++) {
      float s = float(i) / float(RIBBON_LINES - 1) * 2.0 - 1.0;
      float m = p.y - (centerY + halfWidth * s);
      float slope = max(length(vec2(dFdx(m), dFdy(m))), 1e-5);
      float d = abs(m) / slope;
      float core = 1.0 - smoothstep(coreWidth - 0.6, coreWidth + 0.7, d);
      float halo = exp(-d / softness) * 0.2;
      float rim = mix(0.55, 1.0, abs(s));
      float alpha = clamp((core + halo) * weight * rim * (0.62 + 0.38 * fold), 0.0, 0.95);
      vec3 tint = sceneTone(0.2 + 0.25 * ink + 0.45 * depth * core + 0.35 * fold * core);
      colorSum = tint * alpha + colorSum * (1.0 - alpha);
      cover = alpha + cover * (1.0 - alpha);
    }
  }
  float mask = readingCalm(uv) * (0.86 + 0.14 * uPresence);
  outColor = vec4(colorSum * mask, cover * mask);
}`;
