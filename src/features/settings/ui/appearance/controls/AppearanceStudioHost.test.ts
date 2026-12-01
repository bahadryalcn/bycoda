// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeAiStudio } from "../../../model/aiStudio";
import type { AppearanceJobView } from "../../../runtime/appearanceJobs";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("./DesignStudio", () => ({
  DesignStudio: ({
    target,
    onClose,
  }: {
    target: { kind: string; project?: string };
    onClose: () => void;
  }) =>
    createElement(
      "button",
      { "data-studio": `${target.kind}:${target.project ?? ""}`, onClick: onClose },
      "Close studio",
    ),
}));
const { AppearanceStudioHost } = await import("./AppearanceStudioHost");
const { AppearanceGenerationLauncher } = await import("./AppearanceGenerationPanel");
const { resetAppearanceJobs } = await import("../../../runtime/appearanceJobs");
const { resetGeneratorSession, writeGeneratorValue } = await import("./themeGeneratorSession");

let root: Root;
let container: HTMLDivElement;
const job = (extra: Partial<AppearanceJobView>): AppearanceJobView => ({
  jobId: "one",
  kind: "scene",
  name: "Forest lake",
  prompt: "Forest lake",
  startedAt: 1,
  phase: "running",
  confirmed: true,
  ...extra,
});
const show = (...jobs: AppearanceJobView[]) =>
  act(async () => writeGeneratorValue("generationJobs", jobs, []));
const card = () => document.querySelector<HTMLElement>("[data-toast-tone]");
const studio = () => document.querySelector<HTMLElement>("[data-studio]");
const launcher = () =>
  container.querySelector<HTMLElement>('button[aria-label="Generate with AI"]')!;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetGeneratorSession();
  closeAiStudio();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(AppearanceGenerationLauncher),
        createElement(AppearanceStudioHost),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetAppearanceJobs();
  container.remove();
  vi.unstubAllGlobals();
});

it("says that a job was interrupted, or that its result is not saved on the Host", async () => {
  await show(job({ phase: "failed", interrupted: true, detail: "The Host stopped." }));
  expect(card()?.dataset.toastTone).toBe("danger");
  expect(card()?.textContent).toContain("Interrupted");
  expect(card()?.textContent).toContain("The Host stopped.");
  await show(job({ jobId: "three", phase: "failed", damaged: true, detail: "It is damaged." }));
  expect(card()?.textContent).toContain("It is damaged.");
  await show(job({ jobId: "two", phase: "done", unsaved: true }));
  expect(card()?.dataset.toastTone).toBe("success");
  expect(card()?.textContent).toContain("could not save this result");
});

it("follows one job from running to done, and a card click opens its screen", async () => {
  expect(card()).toBeNull();
  await show(job({ project: "/shop" }));
  expect(card()?.dataset.toastTone).toBe("info");
  expect(launcher().getAttribute("aria-description")).toBe("1 running");
  await show(job({ phase: "done", project: "/shop" }));
  expect(document.querySelectorAll("[data-toast-tone]")).toHaveLength(1);
  expect(card()?.dataset.toastTone).toBe("success");
  expect(launcher().getAttribute("aria-description")).toBe("Ready");
  await act(async () => card()!.click());
  await vi.waitFor(() => expect(studio()?.dataset.studio).toBe("scene:/shop"));
  expect(card()).toBeNull();
  // The result was on screen, so closing the studio leaves nothing to announce.
  await act(async () => studio()!.click());
  expect(card()).toBeNull();
  expect(launcher().getAttribute("aria-description")).toBeNull();
});

it("says that it waits for the Host and why, instead of claiming the job runs", async () => {
  await show(job({ confirmed: false, waiting: true, startError: "Connection lost." }));
  expect(card()?.textContent).toContain("Waiting for bycoda Host");
  expect(card()?.textContent).toContain("Connection lost.");
  expect(launcher().getAttribute("aria-description")).toBe("Waiting");
});

it("opens for the app from the Appearance button, even for a project's job", async () => {
  await show(job({ kind: "image", project: "/shop" }));
  await act(async () => launcher().click());
  await vi.waitFor(() => expect(studio()?.dataset.studio).toBe("image:"));
});

it("shows the reason for a failure and reopens a look drawing on the theme screen", async () => {
  await show(
    job({ jobId: "two" }),
    job({
      kind: "image",
      phase: "failed",
      detail: "Usage limit reached.",
      look: { batch: 0, index: 0 },
    }),
  );
  expect(card()?.dataset.toastTone).toBe("danger");
  expect(card()?.textContent).toContain("Usage limit reached.");
  await act(async () => card()!.click());
  await vi.waitFor(() => expect(studio()?.dataset.studio).toBe("themes:"));
});

it("hides a running job's toast on dismiss but still announces its result", async () => {
  await show(job({}));
  const dismiss = card()!.querySelector<HTMLElement>('button[aria-label="Dismiss notice"]')!;
  await act(async () => dismiss.click());
  expect(card()).toBeNull();
  expect(studio()).toBeNull();
  await show(job({ phase: "done" }));
  expect(card()?.dataset.toastTone).toBe("success");
});
