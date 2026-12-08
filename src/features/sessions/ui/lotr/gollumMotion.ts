import { cue, spline, unit, type LotrPerformer, type Track } from "./lotrMotionKit";

const PERIOD = 9600;

/**
 * Furtive crouch and side-to-side scan, then lifting the One Ring aloft as it gleams,
 * whispering over it, and tucking it back close to his chest.
 */
const shoulder: Track = [
  [0, 0],
  [0.9, 0],
  [1.4, -12],
  [2.1, -18],
  [2.6, -54],
  [3.1, -76],
  [3.8, -74],
  [4.3, -44],
  [4.8, -10],
  [5.3, 0],
];

const elbow: Track = [
  [0, 0],
  [0.9, 0],
  [1.4, -22],
  [2.1, -30],
  [2.6, -56],
  [3.1, -68],
  [3.8, -64],
  [4.3, -36],
  [4.8, -12],
  [5.3, 0],
];

const offArm: Track = [
  [0, 0],
  [0.9, 0],
  [1.4, 18],
  [2.1, 24],
  [2.7, 46],
  [3.5, 52],
  [4.2, 26],
  [4.9, 0],
];

const offForearm: Track = [
  [0, 0],
  [0.9, 0],
  [1.4, -44],
  [2.1, -54],
  [2.7, -76],
  [3.5, -80],
  [4.2, -40],
  [4.9, 0],
];

const lean: Track = [
  [0, 0],
  [0.9, 0],
  [1.4, -4],
  [1.9, 4],
  [2.5, -2],
  [3.2, 5],
  [3.9, 4],
  [4.6, -2],
  [5.3, 0],
];

const crouch: Track = [
  [0, 0],
  [0.9, 0],
  [1.5, 0.14],
  [2.2, 0.18],
  [3.1, 0.06],
  [3.8, 0.08],
  [4.5, 0.16],
  [5.3, 0],
];

const look: Track = [
  [0, 0],
  [0.9, 0],
  [1.35, -1],
  [1.85, 1],
  [2.35, 0.25],
  [3.2, 0.5],
  [4.0, 0.4],
  [4.7, 0],
  [5.3, 0],
];

const glow: Track = [
  [0, 0],
  [2.3, 0],
  [2.85, 1],
  [3.95, 1],
  [4.6, 0],
];

export const perform: LotrPerformer = (motion, context) => {
  const phase = context.time % PERIOD;
  const s = phase / 1000;
  const { strength, gesture, emphasis, thought } = context;
  const energy = 0.88 + strength * 0.12;
  const voice = context.working && !context.listening;
  const tilt = spline(s, lean);
  const gaze = spline(s, look);

  motion.action = cue(phase, 850, 4650);
  motion.armAngle = spline(s, shoulder) * energy - gesture * 3;
  motion.forearmAngle = spline(s, elbow) * energy;
  motion.weaponAngle = Math.sin(phase / 180) * 6 * motion.action;
  motion.offArmAngle = spline(s, offArm) * energy;
  motion.offForearmAngle = spline(s, offForearm) * energy;
  motion.armY = -emphasis;

  motion.bodyAngle += tilt * energy - emphasis;
  motion.bodyX = gaze * 3;
  motion.squash = spline(s, crouch);
  motion.headAngle += gaze * 9 + tilt * 0.5 + thought * 3;
  motion.headX += gaze * 4;
  motion.headScaleX = Math.min(motion.headScaleX, 1 - Math.abs(gaze) * 0.07);

  // The Ring shimmers subtly while held aloft.
  const shimmer = 0.9 + Math.sin(phase / 110) * 0.1;
  motion.glow = unit(spline(s, glow) * (0.85 + strength * 0.15) * shimmer);

  if (voice) {
    const hiss = s > 2.95 && s < 3.85 ? 0.8 : 0;
    motion.mouth = Math.max(motion.mouth, hiss);
  }
};
