// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  retry: vi.fn(),
  apply: vi.fn(),
  choose: vi.fn(),
  clear: vi.fn(),
  current: null as string | null,
  appearance: {} as Record<string, unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
// Cancel, recovery and delivery are tested in runtime/appearanceJobs.test.ts.
vi.mock("../../../runtime/appearanceJobs", async (original) => ({
  ...(await original<typeof import("../../../runtime/appearanceJobs")>()),
  startAppearanceJob: mocks.start,
  retryAppearanceJob: mocks.retry,
}));
vi.mock("./applyThemeSuggestion", () => ({
  applyThemeSuggestion: mocks.apply,
  applyDrawnImageTuning: vi.fn(),
}));
vi.mock("../../../model/backgroundLibrary", async (original) => ({
  ...(await original<typeof import("../../../model/backgroundLibrary")>()),
  libraryImageSrc: (image: { path: string }) => image.path,
  loadCurrentLibraryImageId: () => mocks.current,
}));
vi.mock("./lookCompositeRenderer", () => ({
  renderLookCompositeJpeg: vi.fn(async () => "/9j/look"),
  renderImageJpeg: vi.fn(async () => "/9j/picture"),
}));
vi.mock("../../useAppearanceSettings", () => ({
  useAppearanceSettings: () => mocks.appearance,
}));
vi.mock("./ThemeReviewPreview", () => ({ ThemeReviewPreview: () => null }));
vi.mock("./DesignPreview", () => ({ DesignPreview: () => null }));
vi.mock("./SavedDesigns", () => ({ SavedDesigns: () => null }));
vi.mock("./AppearanceModelPicker", () => ({ AppearanceModelPicker: () => null }));
vi.mock("./useThemeGeneratorModel", () => ({
  useThemeGeneratorModel: () => [{ harness: "codex", model: "codex:test" }, vi.fn()],
}));

const { registerBuiltinHarnesses } =
  await import("../../../../../integrations/harness/core/register");
registerBuiltinHarnesses();
const { DesignStudio } = await import("./DesignStudio");
const { generatorSession, resetGeneratorSession, writeGeneratorValue } =
  await import("./themeGeneratorSession");
const { readAppearanceJobs } = await import("../../../runtime/appearanceJobs");
const { placeJobContent } = await import("../../../runtime/deliverAppearanceJob");
const { presentThemes, readLooks } = await import("../../../runtime/themeTurns");
const { openDraft } = await import("../../../runtime/designDrafts");
const { closeAiStudio, openAiStudio, useAiStudio } = await import("../../../model/aiStudio");

type Job = ReturnType<typeof readAppearanceJobs>[number];
const looks = [
  { name: "Ocean", hue: 180, saturation: 50, accent: "#336699" },
  { name: "Forest", hue: 120, saturation: 40, accent: "#228844" },
];
let root: Root;

const text = () => document.body.textContent ?? "";
const find = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
function button(label: string) {
  const found = find(label);
  if (!found) throw new Error(`Missing button ${label}: ${text()}`);
  return found;
}
const click = (label: string) => act(async () => button(label).click());
const field = () => document.querySelector<HTMLTextAreaElement>(".ai-studio-composer textarea")!;
async function send(message: string) {
  await act(async () => writeGeneratorValue("prompt", message, ""));
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}
const request = () => mocks.start.mock.calls.at(-1)?.[0];
const placement = () => mocks.start.mock.calls.at(-1)?.[1];
const image = (path: string) => ({
  id: path,
  path,
  createdMs: 1,
  bytes: 1,
  source: "generated" as const,
  prompt: null,
});
const setJobs = (...jobs: Partial<Job>[]) =>
  act(async () =>
    writeGeneratorValue(
      "generationJobs",
      jobs.map((job, index) => ({
        jobId: `job-${index}`,
        kind: "themes",
        name: "Dusk",
        prompt: "dusk",
        startedAt: index + 1,
        phase: "running",
        confirmed: true,
        ...job,
      })),
      [],
    ),
  );
/** What the job store does when the Host finishes the newest drawing. */
const finishDrawing = (path: string) =>
  act(async () => {
    const jobs = readAppearanceJobs();
    const done = { ...jobs[0]!, phase: "done" as const, image: image(path) };
    writeGeneratorValue("generationJobs", [done, ...jobs.slice(1)], []);
    placeJobContent(done, { image: done.image }, readAppearanceJobs());
  });

function Studio() {
  const target = useAiStudio();
  return target ? createElement(DesignStudio, { target, onClose: closeAiStudio }) : null;
}
async function open(kind: "themes" | "image" | "scene" | "motion" = "themes") {
  await act(async () => {
    openAiStudio({ kind });
    root.render(createElement(Studio));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  localStorage.clear();
  resetGeneratorSession();
  mocks.current = null;
  mocks.choose.mockResolvedValue(true);
  mocks.clear.mockResolvedValue(undefined);
  mocks.retry.mockReturnValue(true);
  mocks.appearance = {
    onChooseChatBackground: mocks.choose,
    onClearChatBackground: mocks.clear,
    chatBackgroundPath: null,
  };
  mocks.start.mockImplementation((job: object, where: object) =>
    writeGeneratorValue<unknown[]>(
      "generationJobs",
      (jobs) => [
        {
          ...job,
          ...where,
          jobId: `started-${jobs.length}`,
          startedAt: 100 + jobs.length,
          phase: "running",
          confirmed: true,
        },
        ...jobs,
      ],
      [],
    ),
  );
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  closeAiStudio();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("starts empty, sends with Enter and shows the message while it works", async () => {
  await open();
  expect(text()).toContain("What do you want to create?");
  expect(find("Use now")).toBeUndefined();
  await send("  midnight ocean ");
  expect(request()).toMatchObject({ kind: "themes", prompt: "midnight ocean", harness: "codex" });
  expect(field().value).toBe("");
  const chat = document.querySelector('[aria-label="Conversation"]')!;
  expect(chat.textContent).toContain("midnight ocean");
  expect(document.querySelectorAll("[data-look-placeholder]")).toHaveLength(3);
  // One generation of a kind at a time; the text waits in the field.
  await send("again");
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(field().value).toBe("again");
});

it("does not send on Shift+Enter or while an input method composes", async () => {
  await open();
  await act(async () => writeGeneratorValue("prompt", "ocean", ""));
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }),
    );
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
    );
  });
  expect(mocks.start).not.toHaveBeenCalled();
});

it("shows look cards in the scheme the stage previews", async () => {
  const { applyThemePreference } = await import("../../../model/appearance");
  applyThemePreference("dark");
  await act(async () =>
    presentThemes("one", [looks[0]!, { ...looks[1]!, scheme: "dark" }], "sea", true),
  );
  await open();
  const canvases = () =>
    [...document.querySelectorAll<HTMLElement>(".theme-look-card .look-art-canvas")].map((item) =>
      Number.parseInt(item.style.getPropertyValue("--surface-user-color").slice(1, 3), 16),
    );
  expect(canvases().every((red) => red < 64)).toBe(true);
  await act(async () => applyThemePreference("light"));
  const [followsApp, alwaysDark] = canvases();
  await act(async () => applyThemePreference("dark"));
  expect(followsApp).toBeGreaterThan(192);
  expect(alwaysDark).toBeLessThan(64);
});

it("puts a look in use only on Use now", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Preview theme Forest");
  expect(mocks.apply).not.toHaveBeenCalled();
  await click("Use now");
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(mocks.apply.mock.calls[0]![1]).toMatchObject({ name: "Forest" });
  expect(button("In use").getAttribute("aria-disabled")).toBe("true");
  expect(mocks.start).not.toHaveBeenCalled();
});

it("changes the shown look with the next message and keeps the original beside the answer", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  expect(text()).toContain("Editing Ocean");
  await send("Clearer dividers");
  expect(request().review).toMatchObject({
    candidate: { name: "Ocean" },
    preview: "/9j/look",
    feedback: "Clearer dividers",
  });
  expect(placement()).toMatchObject({ message: "Clearer dividers", revisionOf: { index: 0 } });
  await act(async () =>
    presentThemes("started-0", [{ ...looks[0]!, name: "Ocean refined" }], "sea"),
  );
  expect(readLooks().map((look) => look.name)).toEqual(["Ocean", "Forest", "Ocean refined"]);
  expect(button("Preview theme Ocean")).toBeTruthy();
  expect(text()).toContain("Editing Ocean refined");
  expect(mocks.apply).not.toHaveBeenCalled();
});

it("asks for something new after Start fresh", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Start fresh");
  await send("desert");
  expect(request()).toMatchObject({ prompt: "desert" });
  expect(request().review).toBeUndefined();
});

it("tries something else for the same description without repeating the looks shown", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea"));
  await click("Try something else");
  expect(request()).toMatchObject({ prompt: "sea", avoid: ["Ocean", "Forest"] });
});

it("changes a picture by sending it along, and replaces it on request", async () => {
  await open("image");
  await act(async () =>
    openDraft({
      kind: "image",
      name: "Lake",
      prompt: "A lake",
      path: "/owned/asset-1.png",
      look: {},
    }),
  );
  await send("Darker sky");
  expect(request()).toMatchObject({
    kind: "image",
    prompt: "Darker sky",
    previousImage: "/9j/picture",
  });
  await setJobs();
  await click("Try something else");
  expect(request()).toMatchObject({ kind: "image", prompt: "A lake", avoid: ["Lake"] });
  expect(request().previousImage).toBeUndefined();
});

it("changes a motion preset from its own settings", async () => {
  await open("motion");
  const look = { working: { style: "pulse", strength: 80 } } as never;
  await act(async () => openDraft({ kind: "motion", name: "Calm", prompt: "Calm", look }));
  await send("Slower");
  expect(request()).toMatchObject({ kind: "motion", previousSource: JSON.stringify(look) });
});

it("keeps the message when the picture to change cannot be read", async () => {
  const { renderImageJpeg } = await import("./lookCompositeRenderer");
  vi.mocked(renderImageJpeg).mockResolvedValueOnce(undefined);
  await open("image");
  await act(async () =>
    openDraft({
      kind: "image",
      name: "Lake",
      prompt: "A lake",
      path: "/owned/asset-1.png",
      look: {},
    }),
  );
  await send("Darker sky");
  expect(mocks.start).not.toHaveBeenCalled();
  expect(field().value).toBe("Darker sky");
  expect(text()).toContain("Could not complete this action.");
});

it("explains a sign-in failure plainly and retries with the account chosen now", async () => {
  await open();
  const raw = "Failed to authenticate: OAuth session expired and could not be refreshed";
  await setJobs({ phase: "failed", detail: raw });
  expect(text()).toContain("Pick a signed-in account in the model picker");
  expect(text()).not.toContain("OAuth");
  await click("Retry Dusk");
  expect(mocks.retry).toHaveBeenCalledWith(
    expect.objectContaining({ jobId: "job-0" }),
    expect.objectContaining({ harness: "codex", model: "codex:test" }),
  );
  await setJobs({ phase: "failed", detail: "The model returned no usable theme." });
  expect(text()).toContain("The model returned no usable theme.");
});

it("returns a request to the message field when its settings are lost", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  mocks.retry.mockReturnValue(false);
  await setJobs({ phase: "failed", kind: "image", name: "Lake", prompt: "A lake" });
  await click("Retry Lake");
  expect(field().value).toBe("A lake");
  expect(button("What to create: Image")).toBeTruthy();
});

it("draws once per look, keeps the last picture while replacing it, and waits for the owner", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await act(async () => {
    button("Generate image").click();
    button("Generate image").click();
  });
  expect(mocks.start).toHaveBeenCalledOnce();
  const card = () => button("Preview theme Ocean");
  expect(card().querySelector('[role="status"]')?.getAttribute("aria-label")).toBe(
    "Generating image…",
  );
  await finishDrawing("/first.png");
  expect(card().querySelector("img")?.getAttribute("src")).toBe("/first.png");
  expect(card().querySelector('[role="status"]')).toBeNull();
  await click("Change image");
  expect(card().querySelector("img")?.getAttribute("src")).toBe("/first.png");
  await finishDrawing("/second.png");
  expect(card().querySelector("img")?.getAttribute("src")).toBe("/second.png");
  expect(mocks.choose).not.toHaveBeenCalled();
  await click("Use now");
  expect(mocks.apply).toHaveBeenCalledOnce();
  expect(mocks.choose).toHaveBeenCalledWith(
    "/second.png",
    expect.objectContaining({ libraryId: "/second.png" }),
  );
});

it("never applies a drawing after the owner moved to another look", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Generate image");
  await click("Preview theme Forest");
  await click("Use now");
  await finishDrawing("/ocean.png");
  expect(mocks.choose).not.toHaveBeenCalled();
});

it("draws the picture a chosen look asks for, unless pictures are off", async () => {
  await open();
  const sunset = { ...looks[1]!, imagePrompt: "Desert at dusk" };
  await act(async () => presentThemes("one", [looks[0]!, sunset], "sea", true));
  await act(async () => writeGeneratorValue("backgroundMode", "none", "auto"));
  await click("Preview theme Forest");
  expect(mocks.start).not.toHaveBeenCalled();
  await act(async () => writeGeneratorValue("backgroundMode", "auto", "auto"));
  await click("Preview theme Forest");
  expect(request()).toMatchObject({ kind: "image", prompt: "Desert at dusk" });
  expect(placement()).toMatchObject({ look: { index: 1 } });
});

it("removes the installed picture when the used look has none", async () => {
  mocks.appearance = { ...mocks.appearance, chatBackgroundPath: "/old.png" };
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Use now");
  expect(mocks.clear).toHaveBeenCalledOnce();
});

it("clears the stage with the dismissed answer it came from", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Dismiss Shuffle looks");
  expect(find("Use now")).toBeUndefined();
  expect(text()).toContain("What do you want to create?");
});

it("revokes a picture whose copy is still pending when the owner changes the look", async () => {
  const pending = Promise.withResolvers<void>();
  let applied = false;
  mocks.choose.mockImplementation(async (_path: string, meta: { isCurrent: () => boolean }) => {
    await pending.promise;
    applied = meta.isCurrent();
    return applied ? "/stored.png" : null;
  });
  await open();
  await act(async () => {
    presentThemes("one", looks, "sea", true);
    writeGeneratorValue("chipImages", { 0: { status: "done", image: image("/cached.png") } }, {});
  });
  await click("Use now");
  generatorSession.invalidateImageIntent();
  await act(async () => pending.resolve());
  expect(mocks.choose).toHaveBeenCalledOnce();
  expect(applied).toBe(false);
  expect(text()).not.toContain("Could not use the generated image");
});

it("polishes a look in place and keeps it one card", async () => {
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await act(async () =>
    placeJobContent(
      {
        jobId: "refine",
        kind: "themes",
        name: "Ocean",
        prompt: "sea",
        startedAt: 2,
        phase: "done",
        confirmed: true,
        autoRefine: true,
        refineOf: { index: 0 },
      },
      { suggestions: [{ ...looks[0]!, name: "Ocean polished" }] },
      readAppearanceJobs(),
    ),
  );
  expect(readLooks().map((look) => look.name)).toEqual(["Ocean polished", "Forest"]);
});

it("swaps the used look between a live scene and a picture", async () => {
  mocks.appearance = { ...mocks.appearance, chatBackgroundPath: "/installed.png" };
  await open();
  await act(async () => presentThemes("one", looks, "sea", true));
  await click("Use now");
  mocks.clear.mockClear();
  await click("Change live background");
  expect(mocks.clear).toHaveBeenCalledOnce();
  expect(readLooks()[0]?.background?.liveScene).not.toBe("none");
  await click("Generate image");
  expect(readLooks()[0]?.background?.liveScene).toBe("none");
  expect(placement()).toMatchObject({ look: { index: 0 } });
});
