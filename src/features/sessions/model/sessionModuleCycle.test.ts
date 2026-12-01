// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

// Shared UI loads the platform clipboard, so loading it must not reach feature screens that
// depend on connections. That cycle stopped the whole app at start.
vi.mock("../../automations/model/machineSnapshot", () => {
  throw new Error("the connection health module must not load automations");
});

it("loads connection health without the features that depend on it", async () => {
  const health = await import("../../connections/model/remoteHealth");
  expect(health.subscribeRemoteRecovered(() => undefined)).toBeTypeOf("function");
});
