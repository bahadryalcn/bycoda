import { vi } from "vitest";

// Loaded by the Host suite on CI only. `vi.waitFor` gives up after one second, but a Windows
// runner whose cores are shared by four files can need longer for one Git or database step.
// A test that passes never waits for the limit, so a green run takes no longer.
const waitFor = vi.waitFor;

vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === "number" ? options : { timeout: 20_000, ...options });
