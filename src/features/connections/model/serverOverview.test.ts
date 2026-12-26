import { it, expect } from "vitest";
import { serverOverview } from "./serverOverview";
import type { ServerRecord } from "./serverInventory";
import type { ForwardStatus } from "./sshForwards";
it("counts only verified Host states and maps multiple running tunnels to one server", () => {
  const states = [
    "connected",
    "unreachable",
    "connecting",
    "needs-auth",
    "host-key",
    "outdated-host",
    "reconnecting",
    "connected",
  ];
  const servers = states.map(
    (id, i) =>
      ({
        id: String(i),
        name: id,
        kind: i === 7 ? "ssh" : "host",
        machine: i === 7 ? undefined : { environmentId: id },
      }) as ServerRecord,
  );
  const rows = ["running", "starting", "running", "stopped"].map(
    (state) => ({ state, connectionId: "7" }) as ForwardStatus,
  );
  const overview = serverOverview(servers, states, rows);
  expect(overview.counts).toEqual({
    all: servers.length,
    online: 1,
    unreachable: 1,
    ssh: 1,
    running: 2,
  });
  expect(servers.filter((server) => overview.matches(server, "running"))).toEqual([servers[7]]);
  expect(serverOverview(servers, states).counts.running).toBeUndefined();
  expect(serverOverview(servers, states, []).counts.running).toBe(0);
});
