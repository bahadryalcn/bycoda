/** Note ids become file names and SQL keys; keep them to one safe, bounded alphabet. */
export function noteIdentifier(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value))
    throw new Error("Invalid note ID");
  return value;
}
