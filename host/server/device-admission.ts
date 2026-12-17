import { setImmediate as nextTurn } from "node:timers/promises";
import type { DeviceAuthority, HostStore } from "../store";

/** HTTP headers only. Each request must still verify its own proof, body and dispatch authorization. */
export function createDeviceAdmission(
  store: Pick<HostStore, "authenticateIncomingDevice" | "deviceAuthority">,
) {
  const queued = new Map<string, Promise<DeviceAuthority | undefined>>();
  async function read(token: string) {
    if (!(await store.authenticateIncomingDevice(token))) return undefined;
    return store.deviceAuthority(token);
  }
  return async (token: string) => {
    let batch = queued.get(token);
    if (!batch) {
      if (queued.size >= 256) return read(token);
      batch = nextTurn().then(() => {
        // Seal BEFORE taking a snapshot. Even a request arriving during a slow
        // lookup must see any revocation or binding change committed by then.
        queued.delete(token);
        return read(token);
      });
      queued.set(token, batch);
    }
    const value = await batch;
    return value && { ...value, ...(value.binding && { binding: { ...value.binding } }) };
  };
}
