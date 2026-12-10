// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ start: vi.fn(), apply: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
// Cancel, retry, recovery and delivery are tested in runtime/appearanceJobs.test.ts.
vi.mock("../../../runtime/appearanceJobs", async (original) => ({
  ...(await original<typeof import("../../../runtime/appearanceJobs")>()),
  startAppearanceJob: mocks.start,
}));
vi.mock("./applyThemeSuggestion", () => ({
  applyThemeSuggestion: mocks.apply,
  applyDrawnImageTuning: vi.fn(),
}));
vi.mock("../../../model/backgroundLibrary", () => ({
  addBackgroundLibraryImage: vi.fn(),
  libraryImageSrc: (image: { path: string }) => image.path,
  loadCurrentLibraryImageId: () => null,
  subscribeBackgroundLibrary: () => () => {},
}));
vi.mock("./useThemeGeneratorModel", () => ({
  useThemeGeneratorModel: () => [{ harness: "codex", model: "test" }, vi.fn()],
}));
vi.mock("../../../../../shared/ui/ImageLightbox", () => ({
  ImageLightbox: ({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) =>
    createElement(
      "div",
      { "data-image-preview": src, "aria-label": alt },
      createElement("button", { onClick: onClose }, "Close preview"),
    ),
}));
const { ThemeGenerator } = await import("./ThemeGenerator");
const { resetGeneratorSession, writeGeneratorValue, generatorSession } =
  await import("./themeGeneratorSession");
const { readAppearanceJobs } = await import("../../../runtime/appearanceJobs");
const { placeJobContent, presentReviewedThemes, replaceSuggestions } =
  await import("../../../runtime/deliverAppearanceJob");
const suggestions = [
  { name: "Ocean", hue: 180, saturation: 50, accent: "#336699" },
  { name: "Forest", hue: 120, saturation: 40, accent: "#228844" },
];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const chooseBackground = vi.fn();
const clearBackground = vi.fn();
let chatBackgroundPath: string | null = null;
function button(label: string) {
  const found = [...host.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.includes(label),
  );
  if (!found) throw new Error(`Missing button ${label}: ${host.textContent}`);
  return found;
}
/** Every look card whose primary button previews `look`. */
const cards = (look: string) =>
  [...host.querySelectorAll(".theme-look-card")].filter((card) =>
    card.querySelector(`[aria-label="Preview theme ${look}"]`),
  );
/** The card's own Generate image action; choosing a look never draws. */
function draw(look: string) {
  const [card] = cards(look);
  const found = [...(card?.querySelectorAll("button") ?? [])].find((item) =>
    item.textContent?.includes("Generate image"),
  );
  if (!found) throw new Error(`Missing Generate image for ${look}: ${host.textContent}`);
  found.click();
}
const image = (path: string) => ({
  id: path,
  path,
  createdMs: 1,
  bytes: 1,
  source: "generated" as const,
  prompt: null,
});
/** What the job store does when the Host finishes the newest drawing. */
const finishDrawing = (path: string) =>
  act(async () => {
    const jobs = readAppearanceJobs();
    const done = { ...jobs[0], phase: "done" as const, image: image(path) };
    writeGeneratorValue("generationJobs", [done, ...jobs.slice(1)], []);
    placeJobContent(done, { image: done.image }, readAppearanceJobs());
  });
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  resetGeneratorSession();
  writeGeneratorValue("suggestions", suggestions, []);
  writeGeneratorValue("withImage", true, false);
  mocks.start.mockImplementation(
    (request: { kind: string; name: string; prompt: string }, placement: object) =>
      writeGeneratorValue<unknown[]>(
        "generationJobs",
        (jobs) => [
          { ...request, ...placement, jobId: request.name, phase: "running", confirmed: true },
          ...jobs,
        ],
        [],
      ),
  );
  chooseBackground.mockResolvedValue(true);
  clearBackground.mockResolvedValue(undefined);
  chatBackgroundPath = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
});
async function render() {
  await act(async () =>
    root.render(
      createElement(ThemeGenerator, {
        appearance: {
          onChooseChatBackground: chooseBackground,
          onClearChatBackground: clearBackground,
          chatBackgroundPath,
        } as never,
      }),
    ),
  );
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("previewing a look leaves Appearance intact until explicit apply", async () => {
  await act(async () => button("Apply Ocean").click());
  await act(async () => button("Preview theme Forest").click());
  expect(mocks.apply).toHaveBeenCalledOnce();
  await act(async () => button("Apply Forest").click());
  expect(mocks.apply).toHaveBeenCalledTimes(2);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(clearBackground).not.toHaveBeenCalled();
});

it("adds a recovered revision beside existing themes and opens it idempotently", async () => {
  const refined = [{ ...suggestions[0]!, name: "Ocean refined" }];
  await act(async () => presentReviewedThemes("review-id", refined, "Ocean brief"));
  await act(async () => presentReviewedThemes("review-id", refined, "Ocean brief"));
  expect(cards("Ocean refined")).toHaveLength(1);
  expect(button("Preview theme Forest")).toBeTruthy();
  expect(button("Preview theme Ocean")).toBeTruthy();
  expect(mocks.apply).not.toHaveBeenCalled();
  await act(async () => button("Apply Ocean refined").click());
  expect(mocks.apply).toHaveBeenCalledOnce();
});
it("draws once and waits for explicit use after preview", async () => {
  await act(async () => {
    button("Apply Ocean").click();
    draw("Ocean");
    draw("Ocean");
  });
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(clearBackground).not.toHaveBeenCalled();
  await finishDrawing("/image.png");
  expect(chooseBackground).not.toHaveBeenCalled();
  await act(async () => button("Preview Ocean").click());
  const preview = host.querySelector("[data-image-preview]");
  expect(preview?.getAttribute("data-image-preview")).toBe("/image.png");
  expect(preview?.getAttribute("aria-label")).toBe("Ocean");
  await act(async () => button("Close preview").click());
  expect(host.querySelector("[data-image-preview]")).toBeNull();
  expect(chooseBackground).not.toHaveBeenCalled();
  await act(async () => button("Use image").click());
  expect(chooseBackground).toHaveBeenCalledOnce();
  expect(mocks.start).toHaveBeenCalledOnce();
});

it("keeps the first preview and installed background while drawing a replacement", async () => {
  chatBackgroundPath = "/installed.png";
  await render();
  await act(async () => button("Apply Ocean").click());
  await act(async () => draw("Ocean"));
  await finishDrawing("/first.png");
  await act(async () => button("Change image").click());
  expect(mocks.start).toHaveBeenCalledTimes(2);
  const previewed = () =>
    host.querySelector("[data-image-preview]")?.getAttribute("data-image-preview");
  await act(async () => button("Preview Ocean").click());
  expect(previewed()).toBe("/first.png");
  await act(async () => button("Close preview").click());
  await finishDrawing("/replacement.png");
  await act(async () => button("Preview Ocean").click());
  expect(previewed()).toBe("/replacement.png");
  expect(chooseBackground).not.toHaveBeenCalled();
  expect(clearBackground).not.toHaveBeenCalled();
});
it("does not apply a drawing after the owner moved to another look", async () => {
  await act(async () => draw("Ocean"));
  await act(async () => button("Preview theme Forest").click());
  await act(async () => button("Apply Forest").click());
  await finishDrawing("/image.png");
  expect(chooseBackground).not.toHaveBeenCalled();
});
it("removes the previous look's image when the new look has none", async () => {
  await act(async () => writeGeneratorValue("withImage", false, false));
  chatBackgroundPath = "/old.png";
  await render();
  await act(async () => button("Apply Ocean").click());
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(clearBackground).toHaveBeenCalledOnce();
  expect(mocks.start).not.toHaveBeenCalled();
});
it("never puts a drawing for an older list on a new card", async () => {
  await act(async () => draw("Ocean"));
  await act(async () => replaceSuggestions([{ ...suggestions[0], name: "Dawn" }], "dawn"));
  await finishDrawing("/ocean.png");
  expect(button("Apply Dawn")).toBeTruthy();
  expect(host.textContent).not.toContain("Use image");
  expect(chooseBackground).not.toHaveBeenCalled();
});

it("revokes an explicit image use while its copy is pending", async () => {
  const pending = Promise.withResolvers<string>();
  let applied = false;
  chooseBackground.mockImplementation(async (_path: string, meta: { isCurrent: () => boolean }) => {
    await pending.promise;
    if (!meta.isCurrent()) return null;
    applied = true;
    return "/stored.png";
  });
  await act(async () =>
    writeGeneratorValue(
      "chipImages",
      {
        0: {
          status: "done",
          image: {
            id: "cached",
            path: "/cached.png",
            createdMs: 1,
            bytes: 1,
            source: "generated",
            prompt: null,
          },
        },
      },
      {},
    ),
  );
  await act(async () => button("Apply Ocean").click());
  expect(mocks.start).not.toHaveBeenCalled();
  await act(async () => button("Use image").click());
  expect(typeof chooseBackground.mock.calls.at(-1)?.[1]?.isCurrent).toBe("function");
  generatorSession.invalidateImageIntent();
  await act(async () => {
    pending.resolve("/stored.png");
    await pending.promise;
  });
  expect(applied).toBe(false);
  expect(host.textContent).not.toContain("Could not use the generated image");
  expect(button("Preview Ocean")).toBeTruthy();
});

it("auto-starts image generation when delivered theme suggestions include an imagePrompt", async () => {
  const autoLook = {
    name: "Sunset",
    hue: 20,
    saturation: 30,
    accent: "#f97316",
    imagePrompt: "Warm desert horizon at dusk",
  };
  await act(async () =>
    placeJobContent(
      {
        jobId: "themes-1",
        kind: "themes",
        name: "Sunset",
        prompt: "warm sunset",
        startedAt: 1,
        phase: "done",
        confirmed: true,
        backgroundMode: "auto",
        request: {
          kind: "themes",
          name: "Sunset",
          prompt: "warm sunset",
          harness: "codex",
          model: "test",
          imageProvider: "gemini",
        },
      },
      { suggestions: [autoLook] },
      readAppearanceJobs(),
      mocks.start,
    ),
  );
  expect(mocks.start).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "image",
      name: "Sunset",
      prompt: "Warm desert horizon at dusk",
      imageProvider: "gemini",
    }),
    expect.objectContaining({ look: { batch: generatorSession.batch(), index: 0 } }),
  );
});

it("shimmers a look's art while its image draws, then shows the image", async () => {
  const shimmer = () => cards("Ocean")[0]?.querySelector('[role="status"]');
  expect(shimmer()).toBeNull();
  await act(async () => draw("Ocean"));
  expect(shimmer()?.getAttribute("aria-label")).toBe("Generating image…");
  await finishDrawing("/ocean.png");
  expect(shimmer()).toBeNull();
  expect(cards("Ocean")[0]?.querySelector("img")?.getAttribute("src")).toBe("/ocean.png");
});

it("holds three card shimmers with one running status while the first looks generate", async () => {
  await act(async () => {
    writeGeneratorValue("suggestions", [], []);
    writeGeneratorValue(
      "generationJobs",
      [{ jobId: "t", kind: "themes", name: "Dusk", prompt: "dusk", phase: "running" }],
      [],
    );
  });
  const placeholders = host.querySelectorAll("[data-look-placeholder]");
  expect(placeholders).toHaveLength(3);
  expect([...placeholders].map((entry) => entry.getAttribute("aria-hidden"))).toEqual([
    null,
    "true",
    "true",
  ]);
  expect(host.querySelectorAll('[role="status"][aria-label="Generating themes…"]')).toHaveLength(1);
  expect(host.textContent).toContain("Generating themes…");
  expect(host.textContent).not.toContain("Your preview appears here");
  await act(async () => writeGeneratorValue("generationJobs", [], []));
  expect(host.querySelectorAll("[data-look-placeholder]")).toHaveLength(0);
  expect(host.textContent).toContain("Your preview appears here");
});

it("swaps the reviewed look between live background and image cleanly", async () => {
  chatBackgroundPath = "/installed.png";
  await render();
  await act(async () => button("Apply Ocean").click());
  await act(async () => button("Change live background").click());
  expect(clearBackground).toHaveBeenCalledOnce();
  await act(async () => button("Change image").click());
  expect(mocks.start).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "image",
      name: "Ocean",
      imageContext: expect.objectContaining({ accent: "#336699" }),
    }),
    expect.objectContaining({ look: { batch: generatorSession.batch(), index: 0 } }),
  );
});

it("applies both theme and ready image in one Apply click and replaces look in place on auto-refine", async () => {
  await act(async () =>
    writeGeneratorValue(
      "chipImages",
      { 0: { status: "done", image: image("/ready-ocean.png") } },
      {},
    ),
  );
  await act(async () => button("Apply Ocean").click());
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(chooseBackground).toHaveBeenCalledWith(
    "/ready-ocean.png",
    expect.objectContaining({ libraryId: "/ready-ocean.png" }),
  );

  const polished = { ...suggestions[0]!, name: "Ocean Polished", hue: 195 };
  await act(async () =>
    placeJobContent(
      {
        jobId: "refine-1",
        kind: "themes",
        name: "Ocean",
        prompt: "ocean",
        startedAt: 2,
        phase: "done",
        confirmed: true,
        autoRefine: true,
        refineOf: { batch: generatorSession.batch(), index: 0 },
      },
      { suggestions: [polished] },
      readAppearanceJobs(),
    ),
  );
  expect(button("Preview theme Ocean Polished")).toBeTruthy();
  expect(cards("Ocean")).toHaveLength(0);
});
