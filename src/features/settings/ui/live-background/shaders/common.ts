/** Segments along each instanced strip of a line scene. */
export const STRIP_SEGMENTS = 160;

/** The surface wraps `uTime` here so it keeps full float precision after days of uptime.
 * The wrap is invisible only while every shader multiplies `uTime` by whole hundredths. */
export const PHASE_PERIOD = Math.PI * 200;

/** Shared palette, theme and reading-column helpers; expects uResolution/uContent/uAccent declared.
 * Only the two theme tokens are used: the shaders vary luminance, alpha and their mix. */
export const SCENE_COMMON = `
float sceneDark() {
  return smoothstep(0.25, 0.6, dot(uContent, vec3(0.2126, 0.7152, 0.0722)));
}
// Nearly clears the reading column on wide panes. Text fills a narrow pane, so there the whole
// field recedes and keeps its weight near the floor. Small thumbnails stay full.
float readingCalm(vec2 uv) {
  float pane = smoothstep(160.0, 360.0, min(uResolution.x, uResolution.y));
  float wide = smoothstep(0.8, 1.4, uResolution.x / max(1.0, uResolution.y));
  float c = (uv.x - 0.5) / 0.31;
  c *= c;
  float column = 1.0 - 0.92 * exp(-c * c);
  float narrow = mix(0.6, 0.3, smoothstep(0.1, 0.8, uv.y));
  return mix(1.0, mix(narrow, column, wide), pane);
}
// 0 = accent body, 1 = highlight toward content (light glow in dark, ink in light).
vec3 sceneTone(float k) {
  return mix(uAccent, uContent, 0.82 * clamp(k, 0.0, 1.0));
}
vec4 grain(vec2 cell) {
  vec4 q = fract(cell.xyxy * vec4(0.1031, 0.1030, 0.0973, 0.1099));
  q += dot(q, q.wzxy + 33.33);
  return fract((q.xxyz + q.yzzw) * q.zywx);
}
// Premultiplied output with static noise of one output step either way, which survives the
// upscaled backing store. Color and alpha need independent noise: over a light page the browser
// adds color and subtracts alpha, so a shared value cancels out and the bands return.
vec4 softOutput(vec3 color, float alpha) {
  vec4 noise = grain(gl_FragCoord.xy) * 2.0 - 1.0;
  // Fully clear pixels stay clean.
  float amount = clamp(alpha, 0.0, 1.0 / 255.0);
  return clamp(vec4(color * alpha, alpha) + noise * amount, 0.0, 1.0);
}
`;

export const FULLSCREEN_VERTEX = `#version 300 es
in vec2 aPoint;
void main() { gl_Position = vec4(aPoint, 0.0, 1.0); }`;
