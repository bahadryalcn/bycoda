function versionParts(version: string): number[] | null {
  const parts = version.trim().split(/[-+]/)[0]!.split(".").map(Number);
  return parts.every((part) => Number.isInteger(part) && part >= 0) ? parts : null;
}

/** Whether `candidate` is a strictly newer x.y.z release than `current`; unreadable is not newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = versionParts(candidate);
  const b = versionParts(current);
  if (!a || !b) return false;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}
