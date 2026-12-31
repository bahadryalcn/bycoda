import { expect, it } from "vitest";
import { deviceProblem, splitDiscoveryErrors } from "./deviceProblems";

it("keeps one waiting phone apart from a failed discovery", () => {
  const waiting = "DEVICE_UNAUTHORIZED: 10.0.0.2:5555: The phone is waiting for approval.";
  expect(splitDiscoveryErrors([waiting, "adb: cannot connect to daemon"])).toEqual({
    devices: { "10.0.0.2:5555": waiting },
    failures: ["adb: cannot connect to daemon"],
    pending: false,
  });
  expect(deviceProblem(waiting)?.message).toContain("tap Allow");
  expect(deviceProblem("spawn adb ENOENT")).toBeUndefined();
});
