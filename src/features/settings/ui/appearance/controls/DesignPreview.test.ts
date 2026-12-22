// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DesignPreview } from "./DesignPreview";
import { GenerationStatus } from "./GenerationStatus";
import { DesignStudio } from "./DesignStudio";

vi.mock("../../useAppearanceSettings", () => ({ useAppearanceSettings: () => ({}) }));
vi.mock("./useGeneration", () => ({ useGeneration: () => ({}) }));
vi.mock("./GenerationComposer", () => ({ GenerationComposer: () => null }));
vi.mock("./SavedDesigns", () => ({ SavedDesigns: () => null }));

vi.mock("../../../runtime/appearanceJobs", () => ({
  isActiveJob: () => true,
  useAppearanceJobs: () =>
    ["image", "scene", "motion", "themes"].map((kind) => ({
      jobId: kind,
      kind,
      name: kind,
      prompt: kind,
      phase: "running",
    })),
}));

it("shows three pending looks with one accessible status and a cancel action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    await act(async () =>
      root.render(createElement(DesignStudio, { target: { kind: "themes" }, onClose: vi.fn() })),
    );
    const reply = document.querySelector("[data-look-placeholder]")?.closest(".studio-reply");
    expect(reply?.querySelectorAll("[data-look-placeholder]")).toHaveLength(3);
    expect(
      reply?.querySelectorAll('[role="status"][aria-label="Generating themes…"]'),
    ).toHaveLength(1);
    expect(reply?.querySelector('[data-status="running"]')).toBeNull();
    expect(reply?.textContent).not.toContain("Generating themes…");
    expect(reply?.querySelector("button")?.textContent).toContain("Cancel");
  } finally {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});

it.each(["image", "scene", "motion"] as const)(
  "keeps the pending %s preview accessible without repeating the action label",
  (kind) => {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(createElement(DesignPreview, { kind, draft: null }));
    expect(host.querySelectorAll('[role="status"][aria-label]')).toHaveLength(1);
    expect(host.textContent?.trim()).toBe("");
  },
);

it("lets the cancel action own progress without a second running indicator", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    createElement(GenerationStatus, {
      job: {
        jobId: "t",
        name: "Dusk",
        kind: "themes",
        prompt: "dusk",
        phase: "cancelling",
        startedAt: 1,
        confirmed: true,
      },
      retryBlocked: false,
      onRetry: vi.fn(),
      onDismiss: vi.fn(),
    }),
  );
  expect(host.querySelector('[data-status="running"]')).toBeNull();
  expect(host.querySelector("button")?.textContent).toContain("Cancelling…");
});
