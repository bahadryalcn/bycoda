/** Trimmed device name, at most 160 characters, or undefined when empty. */
export function requestedByName(name: unknown): string | undefined {
  return (typeof name === "string" ? name.trim().slice(0, 160) : "") || undefined;
}
