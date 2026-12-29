/** The computer the owner uses now, in any app: this one, or another with the desktop app open. */
export type OwnerAt = "here" | "elsewhere";

let current: OwnerAt | undefined;

/** From the local Host's heartbeat answer; undefined when the owner is away or it is unknown. */
export function setOwnerAt(value: unknown): void {
  current = value === "here" || value === "elsewhere" ? value : undefined;
}

export function ownerAt(): OwnerAt | undefined {
  return current;
}
