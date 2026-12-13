export const THREAD_COUNT = 64;
export const THREAD_SEGMENTS = 192;

/** Shared palette, theme and reading-column helpers; expects uResolution/uContent/uAccent declared.
 * Only the two theme tokens are used: the shaders vary luminance, alpha and their mix. */
export const SCENE_COMMON = `
float sceneDark() {
  return smoothstep(0.25, 0.6, dot(uContent, vec3(0.2126, 0.7152, 0.0722)));
}
// Flat-topped falloff over the reading column on wide chat panes; square thumbnails stay full.
float readingCalm(vec2 uv) {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float wide = smoothstep(1.05, 1.45, aspect);
  float center = exp(-pow(abs(uv.x - 0.5) / 0.32, 3.0));
  return (1.0 - center * 0.72 * wide) * (0.86 + 0.14 * (1.0 - uv.y));
}
// 0 = accent body, 1 = highlight toward content (light glow in dark, ink in light).
vec3 sceneTone(float k) {
  return mix(uAccent, mix(uAccent, uContent, 0.82), clamp(k, 0.0, 1.0));
}
// Sub-LSB ordered noise keeps wide soft gradients free of banding.
float sceneDither() {
  return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
}
`;

export const FULLSCREEN_VERTEX = `#version 300 es
in vec2 aPoint;
void main() { gl_Position = vec4(aPoint, 0.0, 1.0); }`;
