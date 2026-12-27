import { calmReadingColumn, type FullPanePattern, TAU } from "./types";

type Point = readonly [x: number, y: number];

/** Parallel lanes along one centre line. `ends` gives each lane's extra length; OFF leaves the board. */
interface Bus {
  readonly path: readonly Point[];
  readonly ends: readonly number[];
  readonly weight: number;
}

interface Board {
  readonly pitch: number;
  /** Left, top, size and pins per side. */
  readonly chip: readonly [x: number, y: number, size: number, pins: number];
  readonly buses: readonly Bus[];
}

interface Net {
  readonly x: number[];
  readonly y: number[];
  /** Distance from the start at each vertex. */
  readonly at: number[];
  readonly pad: boolean;
  readonly weight: number;
  readonly carrier: boolean;
}

interface Layout {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly chips: { x: number; y: number; size: number; pins: number; pitch: number }[];
  readonly nets: Net[];
}

const OFF = 9999;

// Boards are routed by hand in pixels of an 800 px tall pane: every bus leaves a chip pin, bends
// only at 45 degrees and ends on a pad or runs off the board, and no two buses cross.
const LEFT_BOARD: Board = {
  pitch: 16,
  chip: [90, 430, 120, 6],
  buses: [
    {
      path: [
        [126, 430],
        [126, 360],
        [58, 292],
        [58, 170],
      ],
      ends: [34, 0, -34],
      weight: 1,
    },
    {
      path: [
        [174, 430],
        [174, 340],
        [252, 262],
        [252, 100],
      ],
      ends: [OFF, OFF, OFF],
      weight: 0.8,
    },
    {
      path: [
        [126, 550],
        [126, 630],
        [58, 698],
        [58, 760],
      ],
      ends: [OFF, OFF, OFF],
      weight: 0.8,
    },
    {
      path: [
        [174, 550],
        [174, 610],
        [236, 672],
        [236, 700],
      ],
      ends: [44, 22, 0],
      weight: 1,
    },
    {
      path: [
        [210, 466],
        [262, 466],
        [322, 406],
        [322, 300],
      ],
      ends: [40, 0, -40],
      weight: 1,
    },
    {
      path: [
        [210, 514],
        [270, 514],
        [334, 578],
        [334, 680],
      ],
      ends: [-30, 0, 30],
      weight: 0.8,
    },
    {
      path: [
        [90, 490],
        [40, 490],
      ],
      ends: [OFF, OFF, OFF, OFF],
      weight: 0.6,
    },
    {
      path: [
        [-12, 62],
        [118, 62],
        [172, 116],
        [172, 196],
      ],
      ends: [0, 26, 52],
      weight: 0.8,
    },
  ],
};

const RIGHT_BOARD: Board = {
  pitch: 16,
  chip: [190, 190, 120, 6],
  buses: [
    {
      path: [
        [226, 310],
        [226, 390],
        [138, 478],
        [138, 620],
      ],
      ends: [36, 0, -36],
      weight: 1,
    },
    {
      path: [
        [274, 310],
        [274, 410],
        [344, 480],
        [344, 760],
      ],
      ends: [OFF, OFF, OFF],
      weight: 0.8,
    },
    {
      path: [
        [190, 226],
        [150, 226],
        [92, 168],
        [92, 70],
      ],
      ends: [0, 28, 56],
      weight: 0.8,
    },
    {
      path: [
        [190, 274],
        [138, 274],
        [66, 346],
        [66, 430],
      ],
      ends: [0, 30, 60],
      weight: 1,
    },
    {
      path: [
        [250, 190],
        [250, 130],
        [318, 62],
        [318, 20],
      ],
      ends: [OFF, OFF, OFF, OFF],
      weight: 0.8,
    },
    {
      path: [
        [310, 250],
        [360, 250],
      ],
      ends: [OFF, OFF, OFF, OFF],
      weight: 0.6,
    },
    {
      path: [
        [210, 830],
        [210, 690],
        [250, 650],
        [250, 560],
      ],
      ends: [-30, 0, 30, 60],
      weight: 1,
    },
  ],
};

const TILE_BOARD: Board = {
  pitch: 9,
  chip: [41, 41, 38, 3],
  buses: [
    {
      path: [
        [60, 41],
        [60, 28],
        [44, 12],
        [44, 0],
      ],
      ends: [OFF, OFF, OFF],
      weight: 1,
    },
    {
      path: [
        [79, 60],
        [90, 60],
        [104, 74],
        [104, 98],
      ],
      ends: [-10, 0, 10],
      weight: 1,
    },
    {
      path: [
        [60, 79],
        [60, 92],
        [76, 108],
        [76, 120],
      ],
      ends: [OFF, OFF, OFF],
      weight: 1,
    },
    {
      path: [
        [41, 60],
        [30, 60],
        [16, 46],
        [16, 22],
      ],
      ends: [-10, 0, 10],
      weight: 1,
    },
  ],
};

const PULSE_SPEED = 105;
const PULSE_PERIOD = 12;
const PULSE_LAYERS = 9;

/** Offsets a bus into mitred lanes, so the pitch stays equal through every bend. */
function routeBus(
  board: Board,
  bus: Bus,
  scale: number,
  originX: number,
  originY: number,
  width: number,
  height: number,
  nets: Net[],
) {
  const { path, ends, weight } = bus;
  const last = path.length - 1;
  for (let lane = 0; lane < ends.length; lane++) {
    const offset = (lane - (ends.length - 1) / 2) * board.pitch;
    const pad = ends[lane] !== OFF;
    const net: Net = {
      x: [],
      y: [],
      at: [],
      pad,
      weight,
      carrier: lane % 2 === 1 || weight === 1,
    };
    let length = 0;
    for (let i = 0; i <= last; i++) {
      const [px, py] = path[i]!;
      const before = path[Math.max(0, i - 1)]!;
      const after = path[Math.min(last, i + 1)]!;
      const inLength = Math.hypot(px - before[0], py - before[1]) || 1;
      const outLength = Math.hypot(after[0] - px, after[1] - py) || 1;
      let ax = (px - before[0]) / inLength;
      let ay = (py - before[1]) / inLength;
      let bx = (after[0] - px) / outLength;
      let by = (after[1] - py) / outLength;
      if (i === 0) [ax, ay] = [bx, by];
      if (i === last) [bx, by] = [ax, ay];
      const miter = offset / (1 + ax * bx + ay * by);
      const extend = i === last ? ends[lane]! : 0;
      let x = originX + (px - (ay + by) * miter + ax * extend) * scale;
      let y = originY + (py + (ax + bx) * miter + ay * extend) * scale;
      if (!pad || i === 0) {
        // Off-board runs stop just outside the pane, so pulse timing matches what is visible.
        x = Math.min(width + 12, Math.max(-12, x));
        y = Math.min(height + 12, Math.max(-12, y));
      }
      if (i > 0) length += Math.hypot(x - net.x[i - 1]!, y - net.y[i - 1]!);
      net.x.push(x);
      net.y.push(y);
      net.at.push(length);
    }
    nets.push(net);
  }
}

function buildLayout(width: number, height: number, tile: boolean): Layout {
  const layout: Layout = {
    width,
    height,
    scale: tile
      ? width / 120
      : width <= 640
        ? Math.max(0.6, width / 400)
        : Math.max(0.6, Math.min(width / 1280, height / 800)),
    chips: [],
    nets: [],
  };
  const { scale } = layout;
  const place = (board: Board, originX: number, originY: number) => {
    const [x, y, size, pins] = board.chip;
    layout.chips.push({
      x: originX + x * scale,
      y: originY + y * scale,
      size: size * scale,
      pins,
      pitch: board.pitch * scale,
    });
    for (const bus of board.buses) {
      routeBus(board, bus, scale, originX, originY, width, height, layout.nets);
    }
  };
  if (tile) {
    place(TILE_BOARD, 0, 0);
  } else {
    const top = height / 2 - 400 * scale;
    place(LEFT_BOARD, 0, top);
    // A narrow pane has room for one board; two would cross each other.
    if (width > 640) place(RIGHT_BOARD, width - 400 * scale, top);
  }
  return layout;
}

// The thumbnail and the pane are often on screen together, so each keeps its own layout.
let paneLayout: Layout | null = null;
let tileLayout: Layout | null = null;

function layoutFor(width: number, height: number, tile: boolean): Layout {
  const cached = tile ? tileLayout : paneLayout;
  if (cached && cached.width === width && cached.height === height) return cached;
  const layout = buildLayout(width, height, tile);
  if (tile) tileLayout = layout;
  else paneLayout = layout;
  return layout;
}

/** Adds the part of a net between two distances to the current path. */
function traceSpan(ctx: CanvasRenderingContext2D, net: Net, from: number, to: number) {
  let started = false;
  for (let i = 1; i < net.at.length; i++) {
    const a = net.at[i - 1]!;
    const b = net.at[i]!;
    if (b <= from || a >= to || b === a) continue;
    const t0 = Math.max(0, (from - a) / (b - a));
    const t1 = Math.min(1, (to - a) / (b - a));
    const dx = net.x[i]! - net.x[i - 1]!;
    const dy = net.y[i]! - net.y[i - 1]!;
    if (!started) ctx.moveTo(net.x[i - 1]! + dx * t0, net.y[i - 1]! + dy * t0);
    started = true;
    ctx.lineTo(net.x[i - 1]! + dx * t1, net.y[i - 1]! + dy * t1);
  }
}

export const trace: FullPanePattern = (
  ctx,
  width,
  height,
  time,
  content,
  accent,
  strength,
  tile,
) => {
  const { nets, chips, scale } = layoutFor(width, height, tile);
  const padRadius = tile ? 2.2 : 3.6 * Math.min(1.4, scale);

  // Copper: one path per weight, so overlapping joints never show as darker dots.
  ctx.strokeStyle = content;
  ctx.lineWidth = tile ? 1 : 1.25;
  for (const weight of [0.6, 0.8, 1]) {
    ctx.globalAlpha = (tile ? 0.6 : 0.42) * weight * strength;
    ctx.beginPath();
    for (const net of nets) {
      if (net.weight !== weight) continue;
      const end = net.at.length - 1;
      traceSpan(ctx, net, 0, net.at[end]! - (net.pad ? padRadius : 0));
      if (!net.pad) continue;
      ctx.moveTo(net.x[end]! + padRadius, net.y[end]!);
      ctx.arc(net.x[end]!, net.y[end]!, padRadius, 0, TAU);
    }
    ctx.stroke();
  }

  // Chips: a quiet body, a crisp outline and one contact per pin.
  for (const { x, y, size, pins, pitch } of chips) {
    ctx.beginPath();
    ctx.rect(x, y, size, size);
    ctx.fillStyle = content;
    ctx.globalAlpha = 0.05 * strength;
    ctx.fill();
    ctx.globalAlpha = 0.6 * strength;
    ctx.stroke();
    const contact = tile ? 2.4 : pitch * 0.36;
    ctx.beginPath();
    for (let pin = 0; pin < pins; pin++) {
      const along = size / 2 + (pin - (pins - 1) / 2) * pitch - contact / 2;
      ctx.rect(x + along, y - contact, contact, contact);
      ctx.rect(x + along, y + size, contact, contact);
      ctx.rect(x - contact, y + along, contact, contact);
      ctx.rect(x + size, y + along, contact, contact);
    }
    const notch = tile ? 1.4 : 3 * scale;
    ctx.moveTo(x + size * 0.16 + notch, y + size * 0.16);
    ctx.arc(x + size * 0.16, y + size * 0.16, notch, 0, TAU);
    ctx.fill();
  }

  // Signals: a few soft comets, each built from nested spans so it brightens toward the head
  // without seams. They swell out of the chip and dissolve into the pad.
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.lineCap = "butt";
  ctx.lineWidth = tile ? 1.5 : 2;
  const tail = tile ? 26 : 130 * scale;
  const lead = tail * 0.22;
  const speed = tile ? 26 : PULSE_SPEED * scale;
  let carrier = 0;
  for (const net of nets) {
    if (!net.carrier) continue;
    const offset = (carrier++ * 0.618) % 1;
    const head = ((time / PULSE_PERIOD + offset) % 1) * PULSE_PERIOD * speed;
    const length = net.at[net.at.length - 1]!;
    if (head - tail < length) {
      ctx.globalAlpha = 0.17 * strength;
      for (let k = 1; k <= PULSE_LAYERS; k++) {
        ctx.beginPath();
        traceSpan(
          ctx,
          net,
          head - (tail * k) / PULSE_LAYERS,
          Math.min(length, head + (lead * k) / PULSE_LAYERS),
        );
        ctx.stroke();
      }
    }
    if (!net.pad) continue;
    const away = (head - length - tail * 0.3) / (tail * 0.45);
    const glow = Math.exp(-away * away) * strength;
    if (glow < 0.01) continue;
    const end = net.at.length - 1;
    ctx.globalAlpha = 0.85 * glow;
    ctx.beginPath();
    ctx.arc(net.x[end]!, net.y[end]!, padRadius * 0.72, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 0.16 * glow;
    ctx.beginPath();
    ctx.arc(net.x[end]!, net.y[end]!, padRadius * 2.4, 0, TAU);
    ctx.fill();
  }

  if (!tile) calmReadingColumn(ctx, width, height, 0.16);
};
