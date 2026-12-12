// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SocialClient } from "../../../model/socialClient";
import { InstagramEarningsPanel } from "./InstagramEarningsPanel";

it("keeps earnings visible while the refresh button shows progress", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const read = vi.fn().mockResolvedValueOnce({ values: [{ kind: "total", amount: "€174" }] });
  let finish!: () => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ values: [{ kind: "total", amount: "€180" }] });
      }),
  );
  try {
    await act(async () =>
      root.render(
        createElement(InstagramEarningsPanel, {
          client: { browserInstagramEarnings: read } as unknown as SocialClient,
          accountId: "fixture",
          disabled: false,
        }),
      ),
    );
    const button = container.querySelector("button")!;
    await act(async () => button.click());
    expect(container.textContent).toContain("€174");
    await act(async () => button.click());
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(container.textContent).toContain("€174");
    await act(async () => finish());
    expect(container.textContent).toContain("€180");
    expect(button.hasAttribute("aria-busy")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
