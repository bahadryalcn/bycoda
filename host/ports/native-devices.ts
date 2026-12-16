import { createHash } from "node:crypto";
import { validateDeviceAction } from "../devices/device-host";
import { deviceRecordingsOf } from "../devices/device-recording";
import {
  sourceCalls,
  type DeviceHostBinding,
  type DeviceSourceCalls,
} from "../devices/ssh/device-source-router";
import type { DevicePreviews } from "../devices/device-preview";
import { SSH_SOURCE_ID_PATTERN } from "../devices/ssh/ssh-endpoint";
import type { HostStore } from "../store";
import { validateConversationTool } from "../conversation/conversation-tools";
import { HostDomainAuthorizationError } from "../domains/context";
import {
  DeviceSourceIdSchema,
  LeaseHolderSchema,
  NATIVE_DEVICES_RPC_SCHEMAS,
} from "../../src/shared/model/host-contracts/native-devices";
import type { NativeDeviceOwnerPorts } from "../domains/native-devices/ports";
import type {
  DeviceAction,
  DevicePreviewInput,
  DevicePreviewImpact,
} from "../../src/shared/model/host-contracts/native-devices";

const SOURCE_METHODS = new Set([
  "devices.status",
  "devices.list",
  "devices.preflight",
  "devices.start",
  "devices.setup",
  "devices.stop",
]);

/** The legacy owner path skips schema parsing, so the source id is checked here. */
async function selectSource(
  host: DeviceHostBinding,
  method: string,
  sourceId: unknown,
): Promise<DeviceSourceCalls> {
  if (sourceId === undefined) return host;
  if (!SOURCE_METHODS.has(method)) throw new Error("sourceId applies to whole-host device calls");
  const id = DeviceSourceIdSchema.parse(sourceId);
  if (!SSH_SOURCE_ID_PATTERN.test(id)) throw new Error("Invalid device source id");
  return sourceCalls(host, id);
}

export function bindNativeDevicesOwner(
  adapters: { store: HostStore; host: DeviceHostBinding; previews: DevicePreviews },
  principal: string,
  authorized: () => Promise<boolean>,
): NativeDeviceOwnerPorts {
  const { store, host, previews } = adapters;
  // No caller-supplied owner/deadline can broaden this original paired grant.
  return {
    call: (method, params, retain, effectAdmitted) =>
      store.db.withAuthorization(authorized, async () => {
        if (!(await authorized())) throw new HostDomainAuthorizationError();
        const project =
          params.projectId === undefined
            ? undefined
            : await store.project(String(params.projectId ?? ""));
        const effect = { authorized };
        let result: unknown;
        if (
          method === "devices.preview.mobile.start" ||
          method === "devices.preview.mobile.status" ||
          method === "devices.preview.impact"
        ) {
          const starting = method === "devices.preview.mobile.start",
            impact = method === "devices.preview.impact";
          const allowed = [
            "projectId",
            ...(starting
              ? ["requestId", "deviceId", "url", "installExpoGo", "expectedText"]
              : impact
                ? []
                : ["id", "requestId", "includeFrame"]),
          ];
          if (
            typeof params.projectId !== "string" ||
            !project ||
            Object.keys(params).some((key) => !allowed.includes(key))
          )
            throw new Error("Invalid mobile device preview scope");
          // Preserve the existing paired-owner namespace across HTTP and WS.
          // SQL registration is cwd continuity, not a desktop visibility proof.
          const owner = `mobile:${principal}:${project.id}`;
          const live = async () => {
            try {
              return (await authorized()) && (await store.project(project.id)).cwd === project.cwd;
            } catch {
              return false;
            }
          };
          const originals: Array<() => Promise<boolean>> = [];
          if (!(await live())) throw new HostDomainAuthorizationError();
          if (impact) {
            const snapshot = previews.stopImpact(owner),
              owned: DevicePreviewImpact["owned"] = [];
            for (const row of snapshot.owned) {
              const original = previews.resultAuthority(row.id, owner);
              if ((await original()) && (row.state === "queued" || row.state === "running")) {
                owned.push({ ...row, state: row.state });
                originals.push(original);
              }
            }
            result = {
              activeCount: snapshot.activeCount,
              owned,
              otherActiveCount: snapshot.activeCount - owned.length,
            };
          } else {
            const { projectId: _projectId, ...args } = params;
            if (starting) {
              validateConversationTool("devices.preview", args);
              result = previews.start(args as DevicePreviewInput, owner, live);
              effectAdmitted?.();
            } else {
              const id = (value: unknown) =>
                typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
              if (
                (!id(args.id) && !id(args.requestId)) ||
                (args.id !== undefined && !id(args.id)) ||
                (args.requestId !== undefined && !id(args.requestId)) ||
                (args.includeFrame !== undefined && typeof args.includeFrame !== "boolean")
              )
                throw new Error("Invalid mobile device preview identity");
              // Resolve only a small summary before checking original authority.
              const summary = previews.mobileStatus(
                owner,
                {
                  ...(args.id === undefined ? {} : { id: args.id as string }),
                  ...(args.requestId === undefined ? {} : { requestId: args.requestId as string }),
                },
                false,
              );
              result = await previews.authorizedStatus(
                summary.id,
                owner,
                args.includeFrame === true,
                live,
              );
            }
            originals.push(previews.resultAuthority((result as { id: string }).id, owner));
          }
          const resultAuthority = !impact
            ? originals[0]
            : async () => {
                if (!(await live())) return false;
                for (const check of originals) if (!(await check())) return false;
                // Recheck original callbacks after current-project async lookups too.
                if (!(await live())) return false;
                for (const check of originals) if (!(await check())) return false;
                return true;
              };
          retain(resultAuthority);
          if (!(await resultAuthority())) throw new HostDomainAuthorizationError();
        } else if (
          method === "devices.recording.start" ||
          method === "devices.recording.stop" ||
          method === "devices.recording.status"
        ) {
          if (!(await authorized())) throw new HostDomainAuthorizationError();
          const { projectId: _projectId, ...args } = params;
          // Same owner scope as the HTTP owner RPC, so either transport can stop a recording.
          const recordings = deviceRecordingsOf(store);
          if (method === "devices.recording.start") effectAdmitted?.();
          result = await recordings.call(method, args, { scope: "owner", agent: false });
          if (method === "devices.recording.stop") effectAdmitted?.();
        } else if (method === "devices.preview" || method === "devices.preview.status") {
          const { previewOwner, previewExpiresAt, projectId: _projectId, ...args } = params;
          if (
            previewOwner !== undefined &&
            (typeof previewOwner !== "string" || previewOwner.length > 1024)
          )
            throw new Error("Invalid preview owner hint");
          if (
            previewExpiresAt !== undefined &&
            (!Number.isSafeInteger(previewExpiresAt) || Number(previewExpiresAt) < 0)
          )
            throw new Error("Invalid preview expiry");
          validateConversationTool(method, args);
          const owner =
            "paired:" +
            createHash("sha256")
              .update(
                JSON.stringify([store.environmentId, principal, previewOwner ?? "native-owner"]),
              )
              .digest("hex");
          const live = async () =>
            (await authorized()) &&
            (previewExpiresAt === undefined || Date.now() < Number(previewExpiresAt));
          if (!(await live())) throw new HostDomainAuthorizationError();
          result =
            method === "devices.preview"
              ? previews.start(args as DevicePreviewInput, owner, live)
              : await previews.authorizedStatus(
                  String(args.id),
                  owner,
                  args.includeFrame === true,
                  live,
                );
          if (method === "devices.preview") effectAdmitted?.();
          const original = previews.resultAuthority((result as { id: string }).id, owner);
          // A caller may further shorten its own result; original authority is checked last.
          retain(
            previewExpiresAt === undefined
              ? original
              : async () => (await live()) && (await original()),
          );
          if (!(await original()) || !(await live())) throw new HostDomainAuthorizationError();
        } else {
          retain(authorized);
          const source = await selectSource(host, method, params.sourceId);
          if (method === "devices.setup" && typeof params.agentAccess !== "boolean")
            throw new Error("Choose whether agents may control devices");
          if (
            method === "devices.boot" ||
            method === "devices.capture" ||
            method === "devices.stream" ||
            method === "devices.control.status" ||
            method === "devices.control.claim" ||
            method === "devices.control.release" ||
            method === "devices.control.renew" ||
            method === "devices.inspect" ||
            method === "devices.action"
          ) {
            const id = String(params.deviceId ?? "");
            if (!id || id.length > 200) throw new Error("Invalid device ID");
            if (method === "devices.action") validateDeviceAction(params.action as DeviceAction);
          }
          if (
            method === "devices.setup" ||
            method === "devices.start" ||
            method === "devices.boot" ||
            method === "devices.capture"
          )
            effectAdmitted?.();
          if (method === "devices.status") result = await source.status(effect);
          else if (method === "devices.list") {
            const listed = await source.list(effect);
            const held = await host.control.holders();
            result = {
              ...listed,
              devices: listed.devices.map((device) =>
                held.has(device.id) ? { ...device, heldBy: held.get(device.id) } : device,
              ),
            };
          } else if (method === "devices.preflight")
            result = await source.preflight(params.deviceId as string | undefined, effect);
          else if (method === "devices.start") result = await source.start(effect);
          else if (method === "devices.setup") {
            if (typeof params.agentAccess !== "boolean")
              throw new Error("Choose whether agents may control devices");
            result = await source.setup(params.agentAccess, effect);
          } else if (method === "devices.stop")
            result = await previews.stopIdle(() => {
              effectAdmitted?.();
              return source.stop(effect);
            });
          else if (method === "devices.boot")
            result = await host.boot(String(params.deviceId ?? ""), effect);
          else if (method === "devices.capture")
            result = await host.capture(String(params.deviceId ?? ""), effect, {
              maxEdge: params.maxEdge as number | undefined,
            });
          else if (method === "devices.stream")
            // Viewing only: a failed read has no unknown outcome, so it is never
            // marked admitted and its DEVICE_STREAM_UNSUPPORTED text reaches the caller.
            result = await host.streams.read(
              String(params.deviceId ?? ""),
              params.cursor as number | undefined,
              effect,
            );
          else if (method === "devices.touch") {
            const { deviceId, leaseId, touch } =
              NATIVE_DEVICES_RPC_SCHEMAS[method].params.parse(params);
            const owner = `paired:${principal}`;
            result = await host.control.touch(deviceId, owner, leaseId, async () => {
              const leasedEffect = {
                authorized: async () => {
                  if (!(await authorized())) return false;
                  try {
                    await host.control.assert(deviceId, owner, leaseId);
                    return true;
                  } catch {
                    return false;
                  }
                },
              };
              await host.sendTouch(deviceId, leaseId, touch, leasedEffect, effectAdmitted);
              return { accepted: true };
            });
          } else if (method === "devices.control.status")
            result = await host.control.status(String(params.deviceId));
          else if (method === "devices.inspect") {
            const deviceId = String(params.deviceId),
              owner = `paired:${principal}`,
              leaseId = String(params.leaseId ?? "");
            const leasedEffect = {
              authorized: async () => {
                if (!(await authorized())) return false;
                try {
                  await host.control.assert(deviceId, owner, leaseId);
                  return true;
                } catch {
                  return false;
                }
              },
            };
            await host.control.assert(deviceId, owner, leaseId);
            result = await host.inspect(deviceId, `${owner}:${leaseId}`, leasedEffect);
          } else if (method === "devices.control.claim") {
            const owner = `paired:${principal}`;
            const lease = await host.control.claim(
              String(params.deviceId),
              owner,
              String(params.requestId ?? ""),
              authorized,
              undefined,
              authorized,
              LeaseHolderSchema.optional().parse(params.takeOverFrom),
            );
            effectAdmitted?.();
            result = lease;
            void host
              .prepareTouch(lease.deviceId, lease.leaseId, {
                authorized: async () => {
                  if (!(await authorized())) return false;
                  await host.control.assert(lease.deviceId, owner, lease.leaseId);
                  return true;
                },
              })
              .catch(() => {});
          } else if (method === "devices.control.release") {
            const deviceId = String(params.deviceId);
            const leaseId = String(params.leaseId ?? "");
            result = await host.control.release(deviceId, `paired:${principal}`, leaseId, () => {
              effectAdmitted?.();
              // Queue cancellation before handing off the lease. Recovery can outlast this RPC.
              void host.releaseTouch(deviceId, leaseId).catch(() => {});
            });
          } else if (method === "devices.control.renew") {
            result = await host.control.renew(
              String(params.deviceId),
              `paired:${principal}`,
              String(params.leaseId ?? ""),
            );
            effectAdmitted?.();
          } else {
            const deviceId = String(params.deviceId ?? ""),
              owner = `paired:${principal}`,
              leaseId = String(params.leaseId ?? "");
            result = await host.control.execute(
              deviceId,
              owner,
              leaseId,
              String(params.requestId ?? ""),
              params.action,
              async (track) => {
                const leasedEffect = {
                  track,
                  authorized: async () => {
                    if (!(await authorized())) return false;
                    try {
                      await host.control.assert(deviceId, owner, leaseId);
                      return true;
                    } catch {
                      return false;
                    }
                  },
                };
                effectAdmitted?.();
                return host.action(
                  deviceId,
                  params.action as DeviceAction,
                  leasedEffect,
                  `${owner}:${leaseId}`,
                );
              },
              effectAdmitted,
            );
          }
        }
        if (!(await authorized())) throw new HostDomainAuthorizationError();
        return result;
      }),
  };
}
