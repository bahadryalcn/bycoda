import { clamp01, type FullPanePattern, smoothstep } from "./types";

/**
 * A grid of fine plus marks. Size and weight carry the tone: tiny behind the text, full on the
 * flanks and in the lower corners. A broad diagonal wave gives every mark a quarter turn, so a
 * plus leans into an x at the crest and settles as a plus again, without ever turning back.
 */
const MAX_MARKS = 780;
const MIN_STEP = 32;
const TONES = 14;
/** Distance between waves and share of it that is turning, in pane units. */
const WAVE_LENGTH = 1.3;
const WAVE_SHARE = 0.62;
const WAVE_SPEED = 0.085;

// Scratch reused every frame: centre and arm of each mark, plus its tone and accent strength.
const CAPACITY = MAX_MARKS + 200;
const marks = new Float32Array(CAPACITY * 4);
const tones = new Uint8Array(CAPACITY);
const tints = new Uint8Array(CAPACITY);

export const crosses: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const step = tile
    ? Math.min(width, height) / 7
    : Math.max(MIN_STEP, Math.sqrt((width * height) / MAX_MARKS));
  const cols = Math.max(1, Math.round(width / step));
  const rows = Math.max(1, Math.round(height / step));
  const count = Math.min(cols * rows, CAPACITY);
  const unit = tile ? width * 1.25 : Math.max(640, Math.sqrt(width * height));
  const poolRadius = Math.max(1, Math.min(width, height) * 0.8);
  // Scales with the grid, so the composition stays the same at any pane size.
  const column = width * 0.264;

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    // Half-pixel centres keep resting marks crisp instead of smeared over two pixels.
    const x = Math.floor((col + 0.5) * (width / cols)) + 0.5;
    const y = Math.floor((row + 0.5) * (height / rows)) + 0.5;

    let tone = 0.6;
    if (!tile) {
      const depth = y / height;
      const side = smoothstep(column * 0.45, column * 1.18, Math.abs(x - width / 2));
      const left = Math.hypot(x, height - y) / poolRadius;
      const right = Math.hypot(width - x, height - y) / poolRadius;
      const pool = Math.exp(-left * left * 1.9) + Math.exp(-right * right * 1.9);
      tone = clamp01(0.04 + 0.03 * depth + side * (0.3 + 0.24 * depth) + 0.42 * side * pool);
    }

    const travel = ((x + 0.62 * (height - y)) / unit - time * WAVE_SPEED) / WAVE_LENGTH;
    // 0 at the leading edge of the wave, 1 where the quarter turn is complete.
    const turn = clamp01((1 - (travel - Math.floor(travel))) / WAVE_SHARE);
    const crest = Math.sin(turn * Math.PI) ** 2;
    const angle = (Math.PI / 2) * smoothstep(0, 1, turn);
    const value = clamp01(tone * (0.74 + 0.5 * crest));
    const arm = step * (0.035 + 0.27 * value ** 0.8);
    marks[i * 4] = x;
    marks[i * 4 + 1] = y;
    marks[i * 4 + 2] = Math.cos(angle) * arm;
    marks[i * 4 + 3] = Math.sin(angle) * arm;
    tones[i] = Math.min(TONES - 1, Math.floor(value * TONES));
    // A scattered fifth of the marks picks up the accent, gradually, near the crest.
    const chosen = (col * 7 + row * 11 + ((col * row) % 3)) % 5 === 0;
    tints[i] = chosen ? Math.round(crest * value * (TONES - 1)) : 0;
  }

  const trace = (i: number) => {
    const x = marks[i * 4]!;
    const y = marks[i * 4 + 1]!;
    const dx = marks[i * 4 + 2]!;
    const dy = marks[i * 4 + 3]!;
    ctx.moveTo(x - dx, y - dy);
    ctx.lineTo(x + dx, y + dy);
    ctx.moveTo(x + dy, y - dx);
    ctx.lineTo(x - dy, y + dx);
  };

  // Flat ends are crisp at this size and far cheaper than round ones.
  ctx.lineCap = "butt";
  ctx.strokeStyle = content;
  for (let tone = 0; tone < TONES; tone++) {
    const value = (tone + 0.5) / TONES;
    ctx.lineWidth = 0.9 + (tile ? 0.7 : 0.8) * value;
    ctx.globalAlpha = Math.min(1, (0.12 + 0.62 * value) * strength);
    ctx.beginPath();
    for (let i = 0; i < count; i++) if (tones[i] === tone) trace(i);
    ctx.stroke();
  }
  // The accent is laid over the ink, so a mark warms and cools without switching colour.
  ctx.strokeStyle = accent;
  for (let tint = 1; tint < TONES; tint++) {
    const value = tint / (TONES - 1);
    ctx.lineWidth = 1.1 + 1.1 * value;
    ctx.globalAlpha = Math.min(1, 1.5 * value * strength);
    ctx.beginPath();
    for (let i = 0; i < count; i++) if (tints[i] === tint) trace(i);
    ctx.stroke();
  }
};
