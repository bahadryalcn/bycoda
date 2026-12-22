import { t, formatNumber } from "../../../shared/i18n";

/** Minutes of inactivity before every group locks. 0 turns it off. */
export const AUTO_LOCK_MINUTES = [0, 5, 15, 30, 60] as const;
export type AutoLockMinutes = (typeof AUTO_LOCK_MINUTES)[number];
export const AUTO_LOCK_DEFAULT: AutoLockMinutes = 0;
/** The time a first turn-on starts with. */
export const AUTO_LOCK_ON: AutoLockMinutes = 15;

export function parseAutoLockMinutes(value: unknown): AutoLockMinutes {
  return AUTO_LOCK_MINUTES.find((minutes) => minutes === value) ?? AUTO_LOCK_DEFAULT;
}

export function autoLockLabel(minutes: AutoLockMinutes): string {
  return t("{p0} minutes", { p0: formatNumber(minutes) });
}

/** True once the app has seen no input for the whole interval. */
export function autoLockDue(
  lastActivityAt: number,
  now: number,
  minutes: AutoLockMinutes,
): boolean {
  return minutes > 0 && now - lastActivityAt >= minutes * 60_000;
}
