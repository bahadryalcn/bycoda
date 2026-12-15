// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";

// Only "claude" is an installed/available harness in this test, the same
// shape as a user who only enabled one harness in Settings.
vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: (harness: string) => harness === "claude",
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
}));

vi.mock(import("../../../integrations/harness/core/registry"), async (importOriginal) => ({
  ...(await importOriginal()),
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

import { AgentTranscript } from "./AgentTranscript";

describe("second opinion with only one harness installed", () => {
  it("still let the user ask for a second opinion from a different model of the same harness", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Ship it", durationMs: 5_000 },
      { id: "answer", role: "assistant", text: "Done." },
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          createElement(AgentTranscript, {
            blocks,
            harness: "claude",
            onSecondOpinion: () => {},
          }),
        ),
      );
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click(),
      );
      // The row stays enabled when the same harness has another model.
      const row = document.querySelector<HTMLButtonElement>(
        '[role="menu"] [data-menu-id="second-opinion"]',
      )!;
      expect(row.getAttribute("aria-label")).toBe("Second opinion");
      expect(row.disabled).toBe(false);
      expect(row.getAttribute("aria-description")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
