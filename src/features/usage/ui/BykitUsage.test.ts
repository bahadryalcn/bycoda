// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { BykitUsage } from "./BykitUsage";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../data/usageSources", () => ({ checkBykitUsage: read }));

it("checks sessions only on request and clears old measurements after a failed retry", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(BykitUsage)));
    expect(read).not.toHaveBeenCalled();
    await act(async () => node.querySelector("summary")!.click());
    read.mockResolvedValueOnce({
      version: "0.4.23",
      sampledAt: Date.now(),
      partial: true,
      matched: 2,
      transcriptFull: 1,
      transcriptPartial: 1,
      batches: 7,
      turns: 1,
      measured: 3,
      raw: 800,
      printed: 100,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("2 / 7");
    expect(node.textContent).toContain("1 / 1 / 0");
    expect(node.textContent).toContain("700");
    read.mockRejectedValueOnce(new Error("offline"));
    await act(async () => node.querySelector("button")!.click());
    expect(node.querySelector('[role="alert"]')).toBeTruthy();
    expect(node.textContent).not.toContain("700");
  } finally {
    await act(async () => root.unmount());
  }
});
