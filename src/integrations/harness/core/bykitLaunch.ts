import type { ChildProcessHandle } from "./child";

// Hook environment and static MCP registrations belong to the child process.
// A toggle invalidates reuse on the next send, never an in-flight turn.
let generation = 0;
const launches = new WeakMap<ChildProcessHandle, number>();

export function recordBykitLaunch(handle: ChildProcessHandle) {
  launches.set(handle, generation);
}

export function invalidateBykitLaunches() {
  generation++;
}

export function bykitLaunchChanged(handle?: ChildProcessHandle) {
  const started = handle && launches.get(handle);
  return started !== undefined && started !== generation;
}
