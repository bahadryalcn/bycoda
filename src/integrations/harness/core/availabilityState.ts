import type { HarnessId } from "../../../features/sessions/model/session";

/**
 * The probed installer state for every harness. Kept free of the binary
 * resolvers so the model layer can consult it without loading the whole
 * harness integration graph.
 */
export type HarnessAvailability = Record<HarnessId, boolean>;

/**
 * What the probe knows about one harness. `unknown` means no probe has answered for it yet (it is
 * still running, or every attempt failed), which is different from `missing`: the CLI was not found.
 */
export type HarnessVerdict = "present" | "missing" | "unknown";

const verdicts: Record<HarnessId, HarnessVerdict> = {
  claude: "unknown",
  codex: "unknown",
  cursor: "unknown",
  grok: "unknown",
  opencode: "unknown",
  pi: "unknown",
  omp: "unknown",
  fx: "unknown",
  hermes: "unknown",
  antigravity: "unknown",
  acp: "unknown",
};
let version = 0;
let probedAt = 0;
let settled = false;
let probing = false;
const listeners = new Set<() => void>();

export function emitHarnessAvailability() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeHarnessAvailability(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

export function getHarnessAvailabilitySnapshot(): number {
  return version;
}

export function hasProbedHarnessAvailability(): boolean {
  return probedAt > 0;
}

export function isHarnessAvailable(id: HarnessId): boolean {
  return verdicts[id] === "present";
}

/** What the probe last answered for this harness; `unknown` before any answer or after only failures. */
export function harnessAvailabilityVerdict(id: HarnessId): HarnessVerdict {
  return verdicts[id];
}

/** Records one harness's answer; the caller emits when it is done with a batch. */
export function setHarnessVerdict(id: HarnessId, verdict: HarnessVerdict): void {
  verdicts[id] = verdict;
}

export function setHarnessAvailability(next: HarnessAvailability): void {
  for (const id of Object.keys(next) as HarnessId[]) {
    verdicts[id] = next[id] ? "present" : "missing";
  }
}

/**
 * True once a probe round has ended, whether every harness answered or some failed. Unlike
 * `hasProbedHarnessAvailability` it never needs a perfect round, so a UI can stop waiting for it.
 */
export function hasSettledHarnessAvailability(): boolean {
  return settled;
}

export function markHarnessAvailabilitySettled(): void {
  settled = true;
}

/** True while a probe round is running. */
export function isHarnessAvailabilityProbing(): boolean {
  return probing;
}

export function setHarnessAvailabilityProbing(next: boolean): void {
  probing = next;
}

/** When the probe last finished, or `0` before the first probe. */
export function harnessAvailabilityProbedAt(): number {
  return probedAt;
}

export function markHarnessAvailabilityProbed(): void {
  probedAt = Date.now();
}
