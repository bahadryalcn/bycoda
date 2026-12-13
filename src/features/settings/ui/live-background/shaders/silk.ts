import { SCENE_COMMON } from "./common";

export const SILK_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
uniform float uEnergy;
out vec4 outColor;
${SCENE_COMMON}
// Long diagonal satin folds: one broad drape, a pinching secondary fold and a fine ripple.
float silkHeight(vec2 p, float t, float flow) {
  float h = sin(p.x * 2.2 + 1.1 * sin(p.y * 0.9 + t * 0.3) + t * 0.18) * 0.5;
  h += sin(p.x * 3.7 - p.y * 0.6 + 1.4 * sin(p.x * 0.9 - t * 0.24) + 1.3) * 0.25;
  h += sin(p.x * 6.3 + p.y * 1.3 + t * 0.4 + 0.8 * sin(p.y * 1.9 + t * 0.27)) * 0.08 * flow;
  return h;
}
void main() {
  vec2 res = max(uResolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / res;
  float aspect = res.x / res.y;
  // Geometric-mean normalization keeps exact 1:1 fold angles while avoiding narrow-pane
  // over-zoom and ultrawide stripe repetition across thumbnails and desktop viewports.
  float refScale = sqrt(res.x * res.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * res) / refScale * 2.8;
  float c = cos(-0.62);
  float s = sin(-0.62);
  p = mat2(c, -s, s, c) * p;
  float t = uTime;
  float flow = 1.0 + 0.6 * uPresence + 0.5 * uEnergy;
  // Gently boost fold definition on left and right margins of wide panes only.
  float wide = smoothstep(1.05, 1.45, aspect);
  float flank = smoothstep(0.32, 0.92, abs(uv.x - 0.5) * 2.0) * wide;
  float e = 0.004;
  float h = silkHeight(p, t, flow);
  vec2 slope = vec2(silkHeight(p + vec2(e, 0.0), t, flow) - h,
                    silkHeight(p + vec2(0.0, e), t, flow) - h) / e;
  float relief = 0.74 + 0.16 * flank;
  vec3 n = normalize(vec3(-slope * relief, 1.0));
  // A raking key light plus a soft opposing fill let both sides of each drape catch sheen.
  vec3 light = normalize(vec3(-0.55, 0.62, 0.5));
  vec3 halfway = normalize(light + vec3(0.0, 0.0, 1.0));
  vec3 rimLight = normalize(vec3(0.62, -0.38, 0.52));
  vec3 rimHalf = normalize(rimLight + vec3(0.0, 0.0, 1.0));
  float diffuse = max(dot(n, light), 0.0);
  float facing = max(dot(n, halfway), 0.0);
  float sheen = pow(facing, 10.0);
  float spec = pow(facing, 60.0);
  float rim = max(dot(n, rimLight), 0.0);
  float rimSheen = pow(max(dot(n, rimHalf), 0.0), 8.0);
  // Troughs sit in their own shadow.
  float cavity = smoothstep(-0.85, 0.55, h);
  float calm = readingCalm(uv);
  float dark = sceneDark();
  // Dark theme: satin glows out of the ground; troughs fall back to it.
  float darkFlank = 1.0 + 0.18 * flank;
  float lit = 0.08
    + (0.76 * pow(diffuse, 1.45) * cavity
      + 0.14 * rim * rim * (0.35 + 0.65 * cavity)
      + 0.34 * sheen
      + 0.16 * rimSheen * (0.35 + 0.65 * flank)) * darkFlank
    + 0.85 * spec;
  vec3 darkColor = sceneTone(0.22 + 0.4 * sheen + 0.22 * rimSheen + 0.5 * spec + 0.06 * flank * cavity);
  // Light theme: folds read as soft shade with the crests left to the paper.
  float shade = pow(max(1.0 - diffuse * mix(0.58, 1.0, cavity), 0.0), 1.5);
  float lightFlank = 1.0 + 0.16 * flank;
  float shadeAlpha = 0.04 + (0.68 * shade + 0.1 * rimSheen * (0.4 + 0.6 * flank)) * lightFlank;
  vec3 lightColor = mix(uAccent, uContent, clamp(0.26 + 0.34 * shade - 0.08 * sheen, 0.18, 0.64));
  float gain = 0.88 + 0.16 * uPresence + 0.06 * uEnergy;
  float alpha = mix(shadeAlpha, lit, dark) * calm * gain;
  alpha = clamp(alpha + sceneDither() / 255.0, 0.0, 1.0);
  vec3 color = mix(lightColor, darkColor, dark);
  outColor = vec4(color * alpha, alpha);
}`;
