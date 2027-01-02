import { expect, it } from "vitest";
import { shownRoutes } from "./machineRoutes";

it("never hides an active legacy listener behind a disabled address", () => {
  const rows = shownRoutes({
    prefer: "tailscale",
    active: "10.0.0.1:3778",
    routes: [
      { address: "10.0.0.1", source: "reported", kind: "lan", enabled: false },
      { address: "10.0.0.1:3778", source: "direct", kind: "lan", enabled: true },
    ],
  });
  expect(rows.find((route) => route.inUse)).toMatchObject({ source: "direct", enabled: true });
  expect(rows[0].inUse).toBe(false);
});
