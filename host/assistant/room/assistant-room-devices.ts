import { randomUUID } from "node:crypto";
import type {
  DeviceAction,
  DevicePreviewInput,
} from "../../../src/shared/model/host-contracts/native-devices";
import type { ProjectVoiceDeviceAction } from "../../../src/shared/model/voiceToolScope";
import { assertDeviceAuthority } from "../../devices/device-authority";
import type { DeviceHostSurface } from "../../devices/device-host";
import { isCompositeDeviceId } from "../../devices/ssh/ssh-endpoint";
import type { DevicePreviews } from "../../devices/device-preview";
import { assistantThreadLeaseOwner } from "../../devices/lease-holder";

type Authority = () => Promise<boolean>;
type ScopedThread = { id: string; projectId?: string };

/** Retained by device work after the native capture and the request have settled. */
export function roomDeviceAuthority(
  source: { threadId: string; projectId: string; projectCwd: string; signal: AbortSignal },
  ports: {
    outsideScope<T>(work: () => T): T;
    current(): boolean;
    thread(id: string): Promise<ScopedThread | null>;
    project(id: string): Promise<{ cwd: string }>;
    visible(authorized: Authority): Promise<boolean>;
    enabled(): Promise<void>;
    allowed(): Promise<boolean>;
  },
): Authority {
  const generationValid = () => !source.signal.aborted && ports.current();
  const identityValid = async () => {
    if (!generationValid()) return false;
    const thread = await ports.thread(source.threadId);
    return (
      thread?.id === source.threadId &&
      thread.projectId === source.projectId &&
      (await ports.project(source.projectId)).cwd === source.projectCwd &&
      generationValid()
    );
  };
  return () =>
    ports.outsideScope(async () => {
      try {
        if (!(await identityValid()) || !(await ports.allowed())) return false;
        await ports.enabled();
        if (!(await ports.visible(identityValid)) || !(await identityValid())) return false;
        await ports.enabled();
        return generationValid();
      } catch {
        return false;
      }
    });
}

export async function callRoomDevice(
  host: DeviceHostSurface,
  previews: DevicePreviews,
  action: ProjectVoiceDeviceAction,
  input: Record<string, unknown>,
  source: { threadId: string; signal: AbortSignal },
  current: Authority,
  durable: Authority,
) {
  // A device of an SSH device source is a connected machine's device too.
  if (input.machineId !== undefined || isCompositeDeviceId(input.deviceId))
    throw new Error("A connected machine's devices need a real focused session.");
  const owner = assistantThreadLeaseOwner(source.threadId);
  const deviceId = String(input.deviceId);
  const leaseId = String(input.leaseId);
  const requestId = String(input.requestId);
  const authorized = async () => (await current()) && (await durable()) && (await current());
  const effect = { authorized };
  await assertDeviceAuthority(effect);
  const leaseAuthority =
    (id: string): Authority =>
    async () => {
      if (!(await current())) return false;
      await host.control.assert(deviceId, owner, id);
      return current();
    };
  switch (action) {
    case "devices.status":
      return host.status(effect);
    case "devices.preflight":
      return host.preflight(input.deviceId as string | undefined, effect);
    case "devices.start":
      return host.start(effect);
    case "devices.capture":
      return host.capture(deviceId, effect);
    case "devices.preview": {
      const job = previews.start(input as DevicePreviewInput, owner, durable, {
        owner,
        signal: source.signal,
      });
      return previews.authorizedStatus(job.id, owner, false, current);
    }
    case "devices.preview.status":
      return previews.authorizedStatus(
        String(input.id),
        owner,
        input.includeFrame === true,
        current,
      );
    case "devices.control.status":
      return host.control.status(deviceId);
    case "devices.control.claim":
      return host.control.claim(deviceId, owner, requestId, durable, source.signal, authorized);
    case "devices.control.release":
      return host.control.release(deviceId, owner, leaseId);
    case "devices.control.renew":
      return host.control.renew(deviceId, owner, leaseId);
    case "devices.inspect":
      await host.control.assert(deviceId, owner, leaseId);
      return host.inspect(deviceId, `${owner}:${leaseId}`, { authorized: leaseAuthority(leaseId) });
    case "devices.action":
      return host.control.execute(deviceId, owner, leaseId, requestId, input.action, (track) =>
        host.action(
          deviceId,
          input.action as DeviceAction,
          {
            authorized: leaseAuthority(leaseId),
            track,
          },
          `${owner}:${leaseId}`,
        ),
      );
    case "devices.boot": {
      // A boot can change the target's state. Reserve it for this operation before admission.
      const operationId = randomUUID();
      const reservation = new AbortController();
      const lease = await host.control.claim(
        deviceId,
        owner,
        operationId,
        durable,
        AbortSignal.any([source.signal, reservation.signal]),
        authorized,
      );
      try {
        return await host.control.execute(
          deviceId,
          owner,
          lease.leaseId,
          operationId,
          input,
          (track) => host.boot(deviceId, { authorized: leaseAuthority(lease.leaseId), track }),
        );
      } finally {
        // A revoked or still-settling effect retains exclusivity until its tracked work drains.
        reservation.abort();
      }
    }
  }
}
