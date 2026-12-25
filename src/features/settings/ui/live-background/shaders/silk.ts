import { SCENE_COMMON } from "./common";

export const SILK_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform vec3 uContent;
uniform vec3 uAccent;
uniform float uTime;
uniform float uPresence;
out vec4 outColor;
${SCENE_COMMON}
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  // Geometric-mean scale keeps fold angles 1:1 without over-zooming narrow panes.
  vec2 p = (gl_FragCoord.xy - 0.5 * uResolution) / sqrt(uResolution.x * uResolution.y) * 2.8;
  p = mat2(0.814, 0.581, -0.581, 0.814) * p;
  float t = uTime;
  // Long diagonal satin folds: one broad drape, a pinching secondary fold and a fine ripple.
  // The slope is analytic, so the height field is evaluated once per pixel.
  // The main fold sways around a trough on the axis, so its crests stay out at the flanks.
  float a = p.x * 3.0 + 3.14 + 0.9 * sin(p.y * 0.9 + t * 0.2) + 0.4 * sin(t * 0.12);
  float b = p.x * 3.7 - p.y * 0.6 + 1.2 * sin(p.x * 0.9 - t * 0.16) + 2.4;
  float c = p.x * 6.3 + p.y * 1.3 + t * 0.2;
  float h = 0.5 * sin(a) + 0.22 * sin(b) + 0.04 * sin(c);
  vec2 slope = 0.5 * cos(a) * vec2(3.0, 0.81 * cos(p.y * 0.9 + t * 0.2)) +
    0.22 * cos(b) * vec2(3.7 + 1.08 * cos(p.x * 0.9 - t * 0.16), -0.6) +
    0.04 * cos(c) * vec2(6.3, 1.3);
  vec3 n = normalize(vec3(-slope * 0.6, 1.0));
  // One raking key light; its half vector gives the satin sheen along each crest.
  float diffuse = max(dot(n, vec3(-0.569, 0.641, 0.517)), 0.0);
  float facing = max(dot(n, vec3(-0.326, 0.368, 0.871)), 0.0);
  float satin = facing * facing;
  satin *= satin;
  satin *= satin;
  // Troughs sit in their own shadow.
  float cavity = smoothstep(-0.8, 0.6, h);
  float body = diffuse * diffuse * mix(0.25, 1.0, cavity);
  // While a reply streams, a wide gleam slides down the length of the folds.
  float g = 0.5 + 0.5 * cos(p.y * 1.3 + p.x * 0.5 + t * 0.4);
  float gleam = g * g * g * uPresence;
  float dark = sceneDark();
  float lit = 0.01 + 0.33 * body + satin * cavity * (0.21 + 0.12 * gleam);
  // On paper the same folds are dyed cloth: tinted bodies with the sheen left pale along each
  // crest. Inking the troughs instead would put the weight behind the text.
  float shade = 1.0 - satin;
  float shadow = 0.01 + 0.62 * body * (0.35 + 0.65 * shade) + 0.05 * gleam * satin;
  float alpha = mix(shadow, lit, dark) * readingCalm(uv) * (0.86 + 0.14 * uPresence);
  vec3 color = sceneTone(mix(0.12 + 0.3 * shade, 0.08 + 0.42 * satin * cavity + 0.15 * gleam * satin, dark));
  outColor = softOutput(color, alpha);
}`;
