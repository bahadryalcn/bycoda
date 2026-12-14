import { type FullPanePattern, readingCalm, TAU } from "./types";

/**
 * One continuous, asymmetric celestial network across `[0.06..0.94] × [0.09..0.88]`:
 * `[nx, ny, magnitude]` where magnitude `0` = primary anchor star, `1` = secondary, `2` = faint.
 * Two distinct asymmetric star groups on the left and right sky are joined by a whisper-faint
 * upper and lower bridge — never mirrored.
 */
const NODES: readonly (readonly [number, number, 0 | 1 | 2])[] = [
  // Left constellation group: ascending crown, kite, and descending southern tail
  [0.08, 0.17, 1],
  [0.19, 0.11, 0],
  [0.29, 0.22, 1],
  [0.15, 0.34, 0],
  [0.06, 0.51, 2],
  [0.23, 0.48, 1],
  [0.12, 0.72, 1],
  [0.27, 0.85, 0],
  [0.34, 0.67, 2],
  // Central sky bridge: delicate asymmetric traverse across the reading column
  [0.44, 0.27, 2],
  [0.58, 0.36, 1],
  [0.51, 0.78, 2],
  // Right constellation group: high eastern spire, open wings, and luminous heart
  [0.71, 0.14, 1],
  [0.87, 0.09, 2],
  [0.79, 0.29, 0],
  [0.93, 0.37, 1],
  [0.69, 0.49, 1],
  [0.84, 0.56, 0],
  [0.94, 0.74, 2],
  [0.75, 0.88, 1],
];

/** `[from, to, bridge]` — bridge filaments stay extra delicate over the central column. */
const EDGES: readonly (readonly [number, number, 0 | 1])[] = [
  // Left group
  [0, 1, 0],
  [1, 2, 0],
  [1, 3, 0],
  [3, 4, 0],
  [3, 5, 0],
  [2, 5, 0],
  [5, 6, 0],
  [6, 7, 0],
  [5, 8, 0],
  // Central bridges
  [2, 9, 1],
  [9, 10, 1],
  [10, 12, 1],
  [10, 16, 1],
  [8, 11, 1],
  [11, 19, 1],
  // Right group
  [12, 13, 0],
  [12, 14, 0],
  [14, 15, 0],
  [14, 16, 0],
  [14, 17, 0],
  [16, 17, 0],
  [17, 18, 0],
  [17, 19, 0],
];

const NODE_COUNT = NODES.length;
const EDGE_COUNT = EDGES.length;
const FIELD_STAR_COUNT = 84;
const TILE_FIELD_STAR_COUNT = 36;

/** R2 plastic-constant quasi-random steps for clump-free, edge-to-edge field star coverage. */
const R2_X = 0.7548776662466927;
const R2_Y = 0.5698402909980532;
const GOLDEN_PHASE = 2.3999632297;

const MAX_BUCKETS = 4;

// Pre-allocated scratch buffers so rendering allocates zero heap memory per frame.
const starX = new Float64Array(NODE_COUNT);
const starY = new Float64Array(NODE_COUNT);
const starCalm = new Float64Array(NODE_COUNT);
const starPulse = new Float64Array(NODE_COUNT);

const fieldX = new Float64Array(FIELD_STAR_COUNT);
const fieldY = new Float64Array(FIELD_STAR_COUNT);
const fieldR = new Float64Array(FIELD_STAR_COUNT);
const fieldBucket = new Uint8Array(FIELD_STAR_COUNT);

const edgeBucket = new Uint8Array(EDGE_COUNT);
const nodeBucket = new Uint8Array(NODE_COUNT);
const bucketAlphaSum = new Float64Array(MAX_BUCKETS);
const bucketCount = new Uint16Array(MAX_BUCKETS);

function resetBuckets(count: number) {
  for (let b = 0; b < count; b++) {
    bucketAlphaSum[b] = 0;
    bucketCount[b] = 0;
  }
}

function quantizeBucket(alpha: number, maxAlpha: number, buckets: number): number {
  const idx = Math.floor((alpha / maxAlpha) * buckets);
  return idx < 0 ? 0 : idx >= buckets ? buckets - 1 : idx;
}

export const starmap: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const drift = tile ? 1.5 : 4;
  const sizeScale = tile ? 0.82 : 1;

  // 1. Background field stars (low-discrepancy R2 distribution, whisper-calm in the center)
  const fieldCount = tile ? TILE_FIELD_STAR_COUNT : FIELD_STAR_COUNT;
  const fieldTileAtten = tile ? 0.85 : 1;
  const fieldMaxAlpha = 0.48 * strength * fieldTileAtten;

  // Content field stars (4 alpha buckets)
  resetBuckets(4);
  for (let i = 0; i < fieldCount; i++) {
    const nx = (0.17 + (i + 1) * R2_X) % 1;
    const ny = (0.31 + (i + 1) * R2_Y) % 1;
    const x = (0.025 + 0.95 * nx) * width;
    const y = (0.025 + 0.95 * ny) * height;
    fieldX[i] = x;
    fieldY[i] = y;
    fieldR[i] = tile ? 0.55 + (i % 4) * 0.14 : 0.6 + (i % 5) * 0.16;

    const calm = readingCalm(x, y, width, height, 0.2);
    const twinkle = 0.5 + 0.5 * Math.sin(time * (0.65 + (i % 4) * 0.15) + i * GOLDEN_PHASE);
    const alpha = (0.22 + 0.26 * twinkle) * calm * strength * fieldTileAtten;
    if (alpha <= 0.003 || i % 6 === 0) {
      fieldBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, fieldMaxAlpha, 4);
    fieldBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.fillStyle = content;
  for (let b = 0; b < 4; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < fieldCount; i++) {
      if (fieldBucket[i] !== b) continue;
      const x = fieldX[i]!;
      const y = fieldY[i]!;
      const r = fieldR[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // Accent-tinted background field stars (2 alpha buckets)
  resetBuckets(2);
  for (let i = 0; i < fieldCount; i += 6) {
    const x = fieldX[i]!;
    const y = fieldY[i]!;
    const calm = readingCalm(x, y, width, height, 0.2);
    const twinkle = 0.5 + 0.5 * Math.sin(time * (0.7 + (i % 3) * 0.14) + i * GOLDEN_PHASE);
    const alpha = (0.24 + 0.24 * twinkle) * calm * strength * fieldTileAtten;
    if (alpha <= 0.003) {
      fieldBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, fieldMaxAlpha, 2);
    fieldBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.fillStyle = accent;
  for (let b = 0; b < 2; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < fieldCount; i += 6) {
      if (fieldBucket[i] !== b) continue;
      const x = fieldX[i]!;
      const y = fieldY[i]!;
      const r = fieldR[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // 2. Compute gently orbiting constellation node coordinates
  for (let i = 0; i < NODE_COUNT; i++) {
    const node = NODES[i]!;
    const x = node[0] * width + drift * Math.sin(time * 0.31 + i * 2.17);
    const y = node[1] * height + drift * Math.cos(time * 0.27 + i * 2.83);
    starX[i] = x;
    starY[i] = y;
    starCalm[i] = readingCalm(x, y, width, height, 0.2);
    const wave = 0.5 + 0.5 * Math.cos(time * 0.95 - i * GOLDEN_PHASE);
    starPulse[i] = wave * wave * wave;
  }

  // 3. Whisper-fine constellation connecting lines (3 alpha buckets)
  const edgeMaxAlpha = 0.34 * strength;
  const bridgeWeight = tile ? 0.78 : 0.62;
  resetBuckets(3);
  for (let i = 0; i < EDGE_COUNT; i++) {
    const edge = EDGES[i]!;
    const a = edge[0];
    const bNode = edge[1];
    const mx = (starX[a]! + starX[bNode]!) * 0.5;
    const my = (starY[a]! + starY[bNode]!) * 0.5;
    const calm = readingCalm(mx, my, width, height, 0.2);
    const alpha = edgeMaxAlpha * calm * (edge[2] === 1 ? bridgeWeight : 1);
    if (alpha <= 0.003) {
      edgeBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, edgeMaxAlpha, 3);
    edgeBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 0.85 : 0.75;
  for (let b = 0; b < 3; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < EDGE_COUNT; i++) {
      if (edgeBucket[i] !== b) continue;
      const edge = EDGES[i]!;
      ctx.moveTo(starX[edge[0]]!, starY[edge[0]]!);
      ctx.lineTo(starX[edge[1]]!, starY[edge[1]]!);
    }
    ctx.stroke();
  }

  // 4. Delicate whisper-soft accent halos (outer 3.5px–6px + soft inner glow, zero chunky blobs)
  const outerHaloMaxAlpha = 0.19 * strength;
  resetBuckets(3);
  for (let i = 0; i < NODE_COUNT; i++) {
    const alpha = (0.09 + 0.1 * starPulse[i]!) * starCalm[i]! * strength;
    if (alpha <= 0.003) {
      nodeBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, outerHaloMaxAlpha, 3);
    nodeBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.fillStyle = accent;
  for (let b = 0; b < 3; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < NODE_COUNT; i++) {
      if (nodeBucket[i] !== b) continue;
      const mag = NODES[i]![2];
      const r = (3.6 + (2 - mag) * 0.9 + 0.6 * starPulse[i]!) * sizeScale;
      const x = starX[i]!;
      const y = starY[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  const innerHaloMaxAlpha = 0.29 * strength;
  resetBuckets(2);
  for (let i = 0; i < NODE_COUNT; i++) {
    const alpha = (0.15 + 0.14 * starPulse[i]!) * starCalm[i]! * strength;
    if (alpha <= 0.003) {
      nodeBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, innerHaloMaxAlpha, 2);
    nodeBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  for (let b = 0; b < 2; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < NODE_COUNT; i++) {
      if (nodeBucket[i] !== b) continue;
      const mag = NODES[i]![2];
      const r = (2.25 + (2 - mag) * 0.45 + 0.35 * starPulse[i]!) * sizeScale;
      const x = starX[i]!;
      const y = starY[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // 5. Crisp pinpoint constellation star cores (`1.2px–2.2px` in full pane)
  const coreMaxAlpha = 0.96 * strength;
  resetBuckets(3);
  for (let i = 0; i < NODE_COUNT; i++) {
    const alpha = (0.62 + 0.34 * starPulse[i]!) * starCalm[i]! * strength;
    if (alpha <= 0.003) {
      nodeBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, coreMaxAlpha, 3);
    nodeBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.fillStyle = content;
  for (let b = 0; b < 3; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < NODE_COUNT; i++) {
      if (nodeBucket[i] !== b) continue;
      const mag = NODES[i]![2];
      const r = (1.2 + (2 - mag) * 0.35 + 0.28 * starPulse[i]!) * sizeScale;
      const x = starX[i]!;
      const y = starY[i]!;
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }

  // 6. Subtle astronomical diffraction glints on the 5 primary anchor stars (mag 0)
  const glintMaxAlpha = 0.42 * strength;
  resetBuckets(2);
  for (let i = 0; i < NODE_COUNT; i++) {
    if (NODES[i]![2] !== 0) {
      nodeBucket[i] = 255;
      continue;
    }
    const alpha = (0.2 + 0.22 * starPulse[i]!) * starCalm[i]! * strength;
    if (alpha <= 0.003) {
      nodeBucket[i] = 255;
      continue;
    }
    const b = quantizeBucket(alpha, glintMaxAlpha, 2);
    nodeBucket[i] = b;
    bucketAlphaSum[b] = bucketAlphaSum[b]! + alpha;
    bucketCount[b] = bucketCount[b]! + 1;
  }

  ctx.strokeStyle = content;
  ctx.lineWidth = 0.65;
  for (let b = 0; b < 2; b++) {
    const count = bucketCount[b]!;
    if (count === 0) continue;
    ctx.globalAlpha = Math.min(1, bucketAlphaSum[b]! / count);
    ctx.beginPath();
    for (let i = 0; i < NODE_COUNT; i++) {
      if (nodeBucket[i] !== b) continue;
      const arm = (tile ? 3.6 : 5.2) + (tile ? 0.9 : 1.5) * starPulse[i]!;
      const x = starX[i]!;
      const y = starY[i]!;
      ctx.moveTo(x - arm, y);
      ctx.lineTo(x + arm, y);
      ctx.moveTo(x, y - arm);
      ctx.lineTo(x, y + arm);
    }
    ctx.stroke();
  }
};
