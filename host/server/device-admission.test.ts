import { expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { createDeviceAdmission } from "./device-admission";

it("shares a fresh authority lookup per credential only until the read starts", async () => {
  const store = new HostStore(":memory:");
  try {
    await store.ready;
    const owner = await store.issueDevice("owner", "desktop", true);
    const remote = await store.issueDevice("remote", "desktop");
    const admit = createDeviceAdmission(store);
    const authority = vi.spyOn(store, "deviceAuthority");
    const [devices, local] = await Promise.all([
      Promise.all(Array.from({ length: 16 }, () => admit(remote.token))),
      admit(owner.token),
    ]);
    expect(authority).toHaveBeenCalledTimes(2);
    expect(local?.localDesktop).toBe(true);
    expect(devices.every((device) => device?.readAllFiles && !device.localDesktop)).toBe(true);
    expect(devices[0]).not.toBe(devices[1]);
    await store.setDeviceFileAccess(remote.id, owner.token, false);
    expect((await admit(remote.token))?.readAllFiles).toBe(false);
    const binding = { jkt: "thumbprint", x: "public" };
    await store.bindDeviceProofKey(remote.token, binding);
    const [a, b] = await Promise.all([admit(remote.token), admit(remote.token)]);
    expect(a?.binding).toEqual(binding);
    expect(a?.binding).not.toBe(b?.binding);
    await store.revokeToken(remote.token);
    expect(await admit(remote.token)).toBeUndefined();
    expect((await admit(owner.token))?.localDesktop).toBe(true);
  } finally {
    await store.close();
  }
});

it("never joins an in-flight snapshot after revocation, even with a positive credential cache", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const store = {
    authenticateIncomingDevice: async () => true,
    deviceAuthority: vi
      .fn(async () => undefined as { localDesktop: boolean } | undefined)
      .mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return { localDesktop: true };
      }),
  };
  const admit = createDeviceAdmission(store);
  const earlier = admit("same");
  await started.promise;
  try {
    expect(await admit("same")).toBeUndefined();
    expect(store.deviceAuthority).toHaveBeenCalledTimes(2);
  } finally {
    release.resolve();
    await earlier;
  }
});

it("rejects a failed batch and retries from the database on the next request", async () => {
  const store = {
    authenticateIncomingDevice: async () => true,
    deviceAuthority: vi
      .fn(async () => ({ localDesktop: false }))
      .mockRejectedValueOnce(new Error("busy")),
  };
  const admit = createDeviceAdmission(store);
  const results = await Promise.allSettled([admit("device"), admit("device")]);
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(await admit("device")).toEqual({ localDesktop: false });
  expect(store.deviceAuthority).toHaveBeenCalledTimes(2);
});
