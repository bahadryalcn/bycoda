import { themePalette } from "../../../shared/theme/palette";
import {
  facing,
  fillRects,
  limb,
  placeSprite,
  rimRects,
  shift,
  type PacingLook,
  type PacingPose,
  type Rect,
} from "./pacingSprite";

/** A hunched, wide-eyed Gollum for the Lord of the Rings crew; he stops to admire the Ring. */
const G = {
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  skinLit: themePalette.hexd0cbb4,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  skin: themePalette.hexb7b7a7,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  skinShade: themePalette.hex92948b,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  skinDeep: themePalette.hex6a6961,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  hair: themePalette.hex292a29,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  loin: themePalette.hex49372b,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  loinDark: themePalette.hex29231f,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  eye: themePalette.hex7dd3fc,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  eyePupil: themePalette.hex171b20,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  eyeGlint: themePalette.hexfff,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  ring: themePalette.hexfacc15,
  // ui-drift-ignore: theme-palette-literal -- pixel-art sprite palette for Gollum mascot
  ringGlow: themePalette.hexfef9c3,
};

/** Facing right on the 24 x 32 grid, hunched crown around y = 9, bare feet on y = 32. */
function side(step: number, walk: boolean, blink: boolean) {
  const bob = walk ? Math.abs(step) * 1.1 : 0;
  const reach = walk ? step * 2.8 : 0;
  const legs: Rect[] = [];
  const leg = (hip: number, offset: number, skin: string, shade: string) => {
    const lift = walk && offset * step > 0 && Math.abs(step) < 0.85 ? 1.2 : 0;
    legs.push(
      // Bent knee crouching forward, then spindly shin to bare foot.
      [hip + offset * 0.4, 23.5, 2.6, 3.6, skin],
      [hip + 1 + offset * 0.7, 26.2, 2.2, 3.8 - lift, shade],
      [hip + 0.5 + offset, 29.8 - lift, 4.4, 2.2, skin],
    );
  };
  leg(8.5, -reach, G.skinShade, G.skinDeep);
  leg(11.5, reach, G.skin, G.skinShade);

  const eyeColor = blink ? G.skinDeep : G.eye;
  const body = shift(
    [
      // Hunched gaunt torso leaning forward + tattered loincloth.
      [7.5, 16, 7.5, 5.5, G.skin],
      [7.5, 16, 2.5, 5.5, G.skinShade],
      [9.5, 17, 1.2, 3.5, G.skinDeep],
      [13.5, 16.5, 1.5, 3.5, G.skinLit],
      [8, 21, 7, 3.2, G.loin],
      [8, 22.8, 3, 1.8, G.loinDark],
      [12.2, 22.5, 2.4, 2.2, G.loinDark],
      // Forward-jutting neck and pale domed head.
      [11, 14.5, 3.5, 2.5, G.skinShade],
      [10, 9.2, 7.2, 6.2, G.skin],
      [11, 8.6, 5.2, 1.6, G.skinLit],
      [10, 10, 1.8, 5, G.skinShade],
      // Pointed ear on the side of the skull.
      [8.6, 11.2, 2.2, 1.6, G.skinShade],
      [8, 10.6, 1.4, 1.2, G.skinDeep],
      // Sparse dark wisps of hair on the dome.
      [11, 8.2, 1.2, 1.2, G.hair],
      [13.2, 7.9, 1.4, 1.1, G.hair],
      [15, 8.4, 1.1, 1.0, G.hair],
      // Large wide pale-blue eye + dark pupil + glint.
      [14.2, 11.2, 2.6, 2.2, eyeColor],
      ...(blink
        ? []
        : ([
            [15.4, 11.7, 1.1, 1.2, G.eyePupil],
            [14.6, 11.4, 0.7, 0.7, G.eyeGlint],
          ] as Rect[])),
      // Gaunt cheek shadow and wry grin.
      [14.4, 14.2, 2.6, 0.7, G.skinDeep],
      [15.8, 13.5, 1.4, 0.7, G.skinShade],
    ],
    0,
    bob,
  );

  // Spindly arm reaching low and swinging opposite the stride.
  const swing = walk ? -step * 1.8 : 0;
  const arm = shift(
    [
      [11.2, 16.8, 2.2, 4.5, G.skinLit],
      [12.4 + swing, 20.8, 1.9, 4.2, G.skin],
      [13.2 + swing, 24.6, 2.2, 1.6, G.skinShade],
    ],
    0,
    bob,
  );

  return { legs, body, arm };
}

/** Facing the reader: crouches wide-eyed and lifts the gleaming One Ring between both hands. */
function front(beat: number, look: PacingLook) {
  const lift = Math.min(1, 1.7 * Math.sin(beat * Math.PI));
  const tremble = lift > 0.7 ? Math.sin(look.gesture * 38) * 0.35 : 0;
  const eyeColor = look.blink ? G.skinDeep : G.eye;

  const body: Rect[] = [
    // Crouched bow-legged stance and bare feet.
    [7.2, 24, 2.8, 5.8, G.skinShade],
    [14.0, 24, 2.8, 5.8, G.skin],
    [6.2, 29.8, 4.4, 2.2, G.skin],
    [13.4, 29.8, 4.4, 2.2, G.skin],
    // Gaunt torso and tattered loincloth.
    [8.2, 16, 7.6, 5.8, G.skin],
    [8.2, 16, 1.6, 5.8, G.skinShade],
    [14.2, 16, 1.6, 5.8, G.skinShade],
    [10.2, 17.5, 3.6, 0.7, G.skinDeep],
    [10.5, 19.2, 3.0, 0.7, G.skinDeep],
    [8.0, 21.2, 8.0, 3.4, G.loin],
    [9.2, 23.4, 2.4, 1.8, G.loinDark],
    [12.6, 23.2, 2.2, 1.6, G.loinDark],
    // Pale domed head with pointed ears sticking out.
    [6.4, 11.0, 2.0, 1.8, G.skinShade],
    [15.6, 11.0, 2.0, 1.8, G.skinShade],
    [5.8, 10.4, 1.2, 1.2, G.skinDeep],
    [17.0, 10.4, 1.2, 1.2, G.skinDeep],
    [8.0, 8.8, 8.0, 7.0, G.skin],
    [9.2, 8.2, 5.6, 1.6, G.skinLit],
    [8.0, 13.5, 1.6, 2.2, G.skinShade],
    [14.4, 13.5, 1.6, 2.2, G.skinShade],
    // Sparse dark hair wisps on the crown.
    [9.0, 7.8, 1.1, 1.2, G.hair],
    [11.4, 7.5, 1.3, 1.1, G.hair],
    [13.8, 7.9, 1.1, 1.1, G.hair],
    // Huge luminous pale-blue eyes.
    [8.9, 10.9, 2.6, 2.3, eyeColor],
    [12.5, 10.9, 2.6, 2.3, eyeColor],
    ...(look.blink
      ? []
      : ([
          [9.7, 11.4, 1.1, 1.3, G.eyePupil],
          [13.2, 11.4, 1.1, 1.3, G.eyePupil],
          [9.2, 11.1, 0.7, 0.7, G.eyeGlint],
          [12.8, 11.1, 0.7, 0.7, G.eyeGlint],
        ] as Rect[])),
    // Gaunt mouth grinning at the Ring.
    [10.3, 14.3, 3.4, 0.8, G.skinDeep],
  ];

  // Both spindly arms draw inward and lift toward the glowing Ring at chest height.
  const arms: Rect[] = [];
  const ringY = 20.5 - lift * 3.8;
  for (const sideDir of [-1, 1]) {
    const sx = 12 + sideDir * 4.2;
    const sy = 16.8;
    const tx = 12 + sideDir * (3.6 - lift * 1.8) + tremble;
    const ty = ringY + 0.8;
    const angle = Math.atan2(ty - sy, tx - sx);
    const length = Math.hypot(tx - sx, ty - sy);
    const seg = limb(sx, sy, angle, Math.max(2, length), 1.6, G.skin);
    arms.push(...seg.rects);
    arms.push([seg.x - 0.9, seg.y - 0.8, 1.8, 1.6, G.skinLit]);
  }

  // The gleaming One Ring held between his hands, with a subtle sparkle when lifted.
  const ring: Rect[] =
    lift > 0.15
      ? shift(
          [
            [10.6, ringY - 1.4, 2.8, 0.8, G.ring],
            [10.6, ringY + 0.6, 2.8, 0.8, G.ring],
            [10.6, ringY - 0.6, 0.8, 1.2, G.ring],
            [12.6, ringY - 0.6, 0.8, 1.2, G.ring],
            ...(lift > 0.55
              ? ([
                  [11.6, ringY - 2.3, 0.8, 0.8, G.ringGlow],
                  [13.4, ringY - 1.5, 0.7, 0.7, G.ringGlow],
                ] as Rect[])
              : []),
          ],
          tremble,
          0,
        )
      : [];

  return { body, arms, ring };
}

export function drawPacingGollum(
  ctx: CanvasRenderingContext2D,
  x: number,
  baseline: number,
  scale: number,
  p: PacingPose,
  look: PacingLook,
) {
  const face = facing(p);
  ctx.save();
  placeSprite(ctx, x, baseline, scale, face.sx, 6.5);
  if (face.front) {
    const { body, arms, ring } = front(face.beat, look);
    rimRects(ctx, [...body, ...arms]);
    fillRects(ctx, body);
    fillRects(ctx, arms);
    if (ring.length > 0) {
      rimRects(ctx, ring, 0.45);
      fillRects(ctx, ring);
    }
  } else {
    const { legs, body, arm } = side(p.walk ? Math.sin(p.phase) : 0, p.walk, look.blink);
    rimRects(ctx, [...legs, ...body, ...arm]);
    fillRects(ctx, legs);
    fillRects(ctx, body);
    rimRects(ctx, arm, 0.5);
    fillRects(ctx, arm);
  }
  ctx.restore();
}
