import type { ServerRecord } from "./serverInventory";
import type { ForwardStatus } from "./sshForwards";
export type OverviewFilter = "all" | "ssh" | "online" | "unreachable" | "running";

export function serverOverview(
  servers: ServerRecord[],
  health: readonly string[],
  statuses?: ForwardStatus[],
) {
  const ssh = new Set<string>(),
    online = new Set<string>(),
    unreachable = new Set<string>();
  servers.forEach((server, index) => {
    if (server.kind === "ssh") ssh.add(server.id);
    else if (server.machine && health[index] === "connected") online.add(server.id);
    else if (server.machine && health[index] === "unreachable") unreachable.add(server.id);
  });
  const forwards = statuses?.filter((item) => item.state === "running");
  const running = new Set(forwards?.map((item) => item.connectionId));
  return {
    counts: {
      all: servers.length,
      ssh: ssh.size,
      online: online.size,
      unreachable: unreachable.size,
      running: forwards?.length,
    },
    matches: (server: ServerRecord, filter: OverviewFilter) =>
      filter === "all" || { ssh, online, unreachable, running }[filter].has(server.id),
  };
}
