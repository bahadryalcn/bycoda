// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  saveVoiceSettings,
  VOICE_SETTINGS_DEFAULTS,
  type VoiceSettings,
} from "../../../voice/model/voiceSettings";
import type { ClipJob } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { LibraryScreen } from "./LibraryScreen";

const studio = vi.hoisted(() => ({
  add: undefined as ((jobId: string) => Promise<void>) | undefined,
  localMachine: "m1",
  mounted: false,
}));
vi.mock("../../../studio", () => ({
  StudioSettingsSection: (props: { onAddToLibrary?: (jobId: string) => Promise<void> }) => {
    studio.mounted = true;
    studio.add = props.onAddToLibrary;
    return null;
  },
}));
vi.mock("../../../connections/public/localHost", () => ({
  subscribeLocalHost: () => () => undefined,
  localHostIdentity: () => ({ machineId: studio.localMachine, environmentId: "e1" }),
}));
vi.mock("../content/mediaProbe", () => ({
  probeVideo: async (file: File) => ({ durationSeconds: file.name.startsWith("short") ? 4 : 600 }),
}));

let element: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  studio.localMachine = "m1";
  queryClient = new QueryClient();
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
  queryClient.clear();
  saveVoiceSettings({ ...VOICE_SETTINGS_DEFAULTS });
  vi.unstubAllGlobals();
});

const job = (patch: Partial<ClipJob> = {}): ClipJob => ({
  id: "c1",
  name: "Launch talk",
  source: { kind: "video", uploadId: "u1" },
  options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
  status: "queued",
  progress: 0,
  clips: [],
  engine: "local",
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

async function render(
  request: (action: string, input: Record<string, unknown>) => Promise<unknown>,
  options: {
    aiStopped?: boolean;
    voice?: Partial<VoiceSettings>;
    section?: "media" | "clips";
  } = {},
) {
  if (options.voice) saveVoiceSettings({ ...VOICE_SETTINGS_DEFAULTS, ...options.voice });
  const client = {
    request: vi.fn(request),
    uploadClipSource: vi.fn(
      async (_file: File, _progress?: (percent: number) => void, _signal?: AbortSignal) => ({
        uploadId: "u1",
      }),
    ),
  };
  const onNavigate = vi.fn();
  act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(LibraryScreen, {
          client: client as unknown as SocialClient,
          machineId: "m1",
          projectId: "p1",
          shellState: {
            hostOnline: true,
            unreachable: false,
            aiStopped: options.aiStopped ?? false,
          },
          active: true,
          target: { view: "library", librarySection: options.section ?? "clips" },
          onNavigate,
        }),
      ),
    ),
  );
  await settle();
  return { client, onNavigate };
}

const button = (name: string) =>
  [...element.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);

async function pick(name: string) {
  const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File([new Uint8Array(64)], name, { type: "video/mp4" })],
  });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

it("uploads once, starts the job, and keeps the upload for a second attempt", async () => {
  let refused = true;
  const { client } = await render(async (action) => {
    if (action === "clips.list") return refused ? [] : [job()];
    if (action === "clips.create" && refused) throw new Error("10 clip jobs are waiting.");
    return job();
  });
  await pick("Launch talk.mp4");
  await act(async () => button("Create clips")?.click());
  await settle();
  expect(element.textContent).toContain("10 clip jobs are waiting.");

  refused = false;
  await act(async () => button("Create clips")?.click());
  await settle();
  expect(client.uploadClipSource).toHaveBeenCalledTimes(1);
  expect(client.request).toHaveBeenCalledWith(
    "clips.create",
    expect.objectContaining({
      name: "Launch talk",
      projectId: "p1",
      source: { kind: "video", uploadId: "u1" },
      speech: expect.objectContaining({ engine: "local" }),
    }),
  );
  expect(element.textContent).toContain("Queued");
});

it("shows the upload's progress and lets the owner cancel it without an error", async () => {
  const { client } = await render(async () => []);
  client.uploadClipSource.mockImplementationOnce(
    (_file, progress, signal) =>
      new Promise((_resolve, reject) => {
        progress?.(40);
        signal?.addEventListener("abort", () => reject(signal.reason as Error));
      }),
  );
  await pick("Launch talk.mp4");
  await act(async () => button("Create clips")?.click());
  await settle();
  expect(element.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("40");

  await act(async () => button("Cancel upload")?.click());
  await settle();
  expect(element.querySelector('[role="progressbar"]')).toBeNull();
  expect(element.querySelector('[role="alert"]')).toBeNull();
  expect(client.request).not.toHaveBeenCalledWith("clips.create", expect.anything());
  // The file is still chosen, so the owner can start again.
  expect(element.textContent).toContain("Launch talk.mp4");
  await act(async () => button("Create clips")?.click());
  await settle();
  expect(client.request).toHaveBeenCalledWith("clips.create", expect.anything());
});

it("refuses a video that is too short before sending any of it", async () => {
  const { client } = await render(async () => []);
  await pick("short.mp4");
  await act(async () => button("Create clips")?.click());
  await settle();
  expect(client.uploadClipSource).not.toHaveBeenCalled();
  expect(element.textContent).toContain("Choose a video between 10 seconds and 2 hours long.");
});

it("says where the sound goes: info tooltip locally, visible warnings for cloud dictation or stopped AI", async () => {
  await render(async () => []);
  expect(element.querySelector('[role="img"][aria-label="Help"]')).not.toBeNull();
  expect(element.textContent).not.toContain("is sent to");

  await render(async () => [], { voice: { dictationEngine: "openrouter" }, aiStopped: true });
  expect(element.textContent).toContain("is sent to OpenRouter");
  expect(element.textContent).toContain("Social AI is stopped");
});

it("cancels a running job and explains a failed one", async () => {
  let running = job({ status: "rendering", progress: 40 });
  const { client } = await render(async (action) => {
    if (action === "clips.cancel") running = job({ status: "cancelled" });
    return action === "clips.list"
      ? [running, job({ id: "c2", status: "failed", error: "FFmpeg was not found." })]
      : running;
  });
  expect(element.textContent).toContain("Creating clips");
  expect(element.textContent).toContain("FFmpeg was not found.");

  await act(async () => button("Cancel")?.click());
  await settle();
  expect(client.request).toHaveBeenCalledWith("clips.cancel", { id: "c1" });
  expect(element.textContent).toContain("Cancelled");
  expect(button("Cancel")).toBeUndefined();
});

it("lists the finished clips, says when no model chose them, and opens the library", async () => {
  const { client } = await render(async () => [
    job({
      status: "done",
      progress: 100,
      selection: "speech",
      selectionReason: "no_model",
      clips: [{ libraryItemId: "l1", title: "Why we built it", startSeconds: 0, endSeconds: 45 }],
    }),
  ]);
  expect(element.textContent).toContain("Why we built it");
  expect(element.textContent).toContain("0:00–0:45");
  expect(element.textContent).toContain("No AI model was available");
  await act(async () => button("Open in Media")?.click());
  await settle();
  expect(client.request).toHaveBeenCalledWith("library.list", expect.anything());
  expect(button("Create clips")).toBeUndefined();
});

it("offers Studio results to the library only for this computer's Host", async () => {
  const library = async () => ({ items: [] });
  const openGoogleAi = () => act(async () => element.querySelector("summary")?.click());
  const { client } = await render(library, { section: "media" });
  await openGoogleAi();
  await act(async () => studio.add?.("job-1"));
  expect(client.request).toHaveBeenCalledWith("library.addFromStudio", {
    jobId: "job-1",
    projectId: "p1",
  });

  act(() => root.render(null));
  studio.localMachine = "other";
  studio.mounted = false;
  await render(library, { section: "media" });
  await openGoogleAi();
  expect(studio.mounted).toBe(true);
  expect(studio.add).toBeUndefined();
});
