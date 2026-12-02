import { portraitMarks } from "./asciiPortrait";
const REVOLUTION = 2 * Math.PI;
const SIDE_CYCLE = REVOLUTION * 2;
const INK = [0.23, 0.54, 0.94];
const POINTS = portraitMarks.map(([left, top, width, height], index) => {
  const centerX = left + width / 2;
  const centerY = top + height / 2;
  const faceX = (left - 710) * 0.085;
  const faceY = (top - 588) * 0.085;
  const tone = width > 5 || height > 5 ? 7 : 5;
  const axis = width > height * 1.5 ? "h" : height > 10 ? "v" : "";
  const length = (Math.max(width, height) - 2) * 0.085;
  const phase = faceY * 0.21 + faceX * 0.07;
  let mark = "h.1";
  if (!axis && height > 4) mark = "q.18 .27 -.16 .49";
  // Both lips taper to the still corners of the original mouth.
  const weight = Math.exp(-(((centerX - 620) / 138) ** 4 + ((centerY - 844) / 60) ** 4));
  const lipOffset = weight * Math.tanh((centerY - 844) / 15);
  const y = 1 - (2 * (index + 0.5)) / portraitMarks.length;
  const radius = Math.sqrt(1 - y * y);
  const longitude = index * Math.PI * (3 - Math.sqrt(5));
  const swapAt = ((index * 0.61803399) % 1) * 0.8 + 0.1;
  return {
    swapAt,
    faceX,
    faceY,
    tone,
    mark,
    axis,
    length,
    phase,
    lipOffset,
    x: radius * Math.cos(longitude),
    y,
    z: radius * Math.sin(longitude),
  };
});

/** Batch glyphs by opacity so the animation updates three SVG paths on the UI thread. */
export function assistantAsciiPaths(angle: number, morph: number, speech = 0): string[] {
  const paths = ["", "", ""];
  const sine = Math.sin(angle),
    cosine = Math.cos(angle);
  const opening = speech * (0.5 + 0.5 * Math.sin(angle * 14 + 0.7 * Math.sin(angle * 3))) ** 1.6;
  // Hold each side, then dissolve the strokes across the mouth's centerline.
  const phase = angle % SIDE_CYCLE;
  const left = Math.max(0, Math.min(1, (phase - 5.6) / 1.25, (10.5 - phase) / 1.25));
  for (const point of POINTS) {
    const depth = point.z * cosine - point.x * sine;
    const orbX = 39 * (point.x * cosine + point.z * sine);
    const orbY = 39 * (point.y * 0.943 - depth * 0.333);
    const wave = morph && point.axis ? Math.sin(angle * 3 + point.phase) : 0;
    const shift = wave * Math.min(1.5, point.length * 0.55);
    const mirrored = left > point.swapAt;
    const visibility = Math.min(1, Math.abs(left - point.swapAt) / 0.09);
    const sourceX =
      (point.axis === "h" ? shift : 0) + point.faceX + sine * (point.tone / 8 - 0.5) * 1.8;
    const faceX = mirrored ? 2 * ((620 - 710) * 0.085) - sourceX : sourceX;
    const faceY = (point.axis === "v" ? shift : 0) + point.faceY + opening * point.lipOffset * 2.9;
    const x = Math.round((50 + orbX + (faceX - orbX) * morph) * 10) / 10;
    const y = Math.round((50 + orbY + (faceY - orbY) * morph) * 10) / 10;
    const sphereInk = 0.43 + depth * 0.36;
    if (morph >= 0.99 && visibility < 0.1) continue;
    const ink = sphereInk + ((point.tone / 8) * visibility - sphereInk) * morph;
    const bucket = Math.min(2, Math.floor(ink * 3));
    let mark = "h.1";
    if (morph >= 0.68) {
      mark = point.axis
        ? point.axis +
          (point.length * (0.95 - wave * 0.55) * (mirrored && point.axis === "h" ? -1 : 1)).toFixed(
            2,
          )
        : point.mark;
    }
    paths[bucket] += `M${x} ${y}${mark}`;
  }
  return paths;
}

export function paintAsciiFace(
  context: CanvasRenderingContext2D,
  size: number,
  ink: string,
  angle: number,
  morph: number,
  speech: number,
) {
  context.save();
  context.scale(size / 100, size / 100);
  context.lineWidth = 0.56;
  context.lineCap = "round";
  context.strokeStyle = ink;
  assistantAsciiPaths(angle, morph, speech).forEach((path, i) => {
    context.globalAlpha = INK[i];
    context.stroke(new Path2D(path));
  });
  context.restore();
}
