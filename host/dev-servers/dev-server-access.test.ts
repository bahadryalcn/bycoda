import { expect, it } from "vitest";
import { DevServerAccess } from "./dev-server-access";
import type { DevServerDetails } from "../../src/features/host-tools/devServerTypes";

function fixture() {
  const address = { port: 4100 };
  const params = {
    projectId: "project",
    id: "dev",
    identity: { pid: 42, startedAt: "birth" },
    port: address.port,
    address: "127.0.0.1",
  };
  const details: DevServerDetails = {
    server: {
      id: "dev",
      projectId: "project",
      process: { pid: 42, startedAt: "birth", name: "node" },
      endpoints: [
        { port: address.port, address: "127.0.0.1", url: `http://127.0.0.1:${address.port}` },
      ],
      managed: false,
      state: "running",
      name: "dev",
      association: "cwd",
      logsAvailable: false,
    },
    descendants: [],
    affectedPorts: [address.port],
  };
  const resolve = async () => details;
  const service = new DevServerAccess(resolve, () => false);
  return { params, details, resolve, service };
}

it("keeps project, birth identity, association and own-port checks on v1", async () => {
  const { params, details, resolve, service } = fixture();
  await expect(service.endpoint({ ...params, projectId: "another" })).rejects.toThrow();
  await expect(
    service.endpoint({ ...params, identity: { pid: 42, startedAt: "later" } }),
  ).rejects.toThrow();
  await expect(new DevServerAccess(resolve, () => true).endpoint(params)).rejects.toThrow();
  details.server.association = "uncertain";
  await expect(service.endpoint(params)).rejects.toThrow();
});

it("uses loopback for wildcard listeners on v1", async () => {
  const { params, details, service } = fixture();
  details.server.endpoints[0].address = "*";
  expect(await service.endpoint({ ...params, address: "*" })).toMatchObject({
    connectAddress: "127.0.0.1",
  });
});
