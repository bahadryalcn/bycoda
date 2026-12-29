// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import type { HostProject } from "../../../connections/public/protocol";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { LibraryScreen } from "./LibraryScreen";

const studio = vi.hoisted(() => ({
  add: undefined as ((jobId: string) => Promise<void>) | undefined,
  mounted: false,
  localMachine: "m1",
}));
vi.mock("../../../studio", () => ({
  StudioSettingsSection: (props: { onAddToLibrary?: (jobId: string) => Promise<void> }) => {
    studio.mounted = true;
    studio.add = props.onAddToLibrary;
    return createElement("div", { "data-testid": "google-ai-studio" }, "Google AI Studio");
  },
}));
vi.mock("../../../connections/public/localHost", () => ({
  subscribeLocalHost: () => () => undefined,
  localHostIdentity: () => ({ machineId: studio.localMachine, environmentId: "e1" }),
}));
vi.mock("../content/mediaProbe", () => ({
  probeVideo: async () => ({ durationSeconds: 600 }),
}));

const Component = withQueryClient(LibraryScreen);
let element: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  studio.mounted = false;
  studio.add = undefined;
  studio.localMachine = "m1";
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

const account = (id: string, name: string, patch: Partial<SocialAccount> = {}) =>
  ({
    id,
    name,
    platform: "x",
    connected: true,
    grants: { p1: ["draft"] },
    ...patch,
  }) as SocialAccount;
const accounts = [account("a1", "Studio"), account("a2", "Shop", { grants: {} })];
const projects = [
  { id: "p1", name: "Launch" },
  { id: "p2", name: "Shop site" },
] as HostProject[];
const signature = {
  id: "s1",
  name: "Links",
  text: "example.com",
  autoAdd: true,
  createdAt: 1,
  updatedAt: 1,
};
const set = {
  id: "set1",
  name: "Weekly",
  accountIds: ["a1", "gone"],
  signatureId: "s1",
  platform: { a1: { note: "kept by the Host" } },
  createdAt: 1,
  updatedAt: 1,
};
const item = {
  id: "m1",
  name: "Cover",
  media: {
    kind: "document",
    mime: "application/pdf",
    name: "cover.pdf",
    bytes: 10,
    uploadId: "u1",
  },
  source: "upload",
  tags: ["brand"],
  createdAt: 1,
};

type Handler = (input?: Record<string, unknown>) => unknown;

function fakeClient(
  handlers: Record<string, Handler> = {},
  snapshotAccounts:
    | SocialAccount[]
    | (() => Promise<{ snapshot?: { accounts: SocialAccount[] } }>) = accounts,
) {
  const answers: Record<string, Handler> = {
    "sets.list": () => [set],
    "signatures.list": () => [signature],
    "library.list": () => ({ items: [item] }),
    "clips.list": () => [],
    ...handlers,
  };
  const request = vi.fn(async (action: string, input?: Record<string, unknown>) => {
    const answer = answers[action];
    if (!answer) throw new Error(`Unexpected ${action}`);
    return answer(input);
  });
  const sectionSnapshot = vi.fn(
    typeof snapshotAccounts === "function"
      ? snapshotAccounts
      : async () => ({ snapshot: { accounts: snapshotAccounts } }),
  );
  const uploadClipSource = vi.fn(
    async (_file: File, _progress?: (percent: number) => void, _signal?: AbortSignal) => ({
      uploadId: "u-upload",
    }),
  );
  return {
    client: { request, sectionSnapshot, uploadClipSource } as unknown as SocialClient,
    request,
    sectionSnapshot,
    uploadClipSource,
    inputs: (action: string) =>
      request.mock.calls.filter(([name]) => name === action).map(([, input]) => input),
  };
}

const flush = async () => {
  for (let round = 0; round < 4; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === label || node.textContent?.trim() === label,
  )!;
const radio = (label: string) =>
  [...element.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (node) => node.textContent?.trim() === label,
  )!;
const click = async (target: HTMLElement) => {
  await act(async () => target.click());
  await flush();
};
const field = (label: string, scope: ParentNode = dialog()!) => {
  const owner = [...scope.querySelectorAll<HTMLLabelElement>("label")].find((node) =>
    node.textContent?.trim().startsWith(label),
  )!;
  return (owner.control ?? document.getElementById(owner.htmlFor)) as
    | HTMLInputElement
    | HTMLTextAreaElement;
};
const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

async function mount(
  client: SocialClient,
  extra: Partial<Parameters<typeof LibraryScreen>[0]> = {},
) {
  const onNavigate = vi.fn();
  await act(async () =>
    root.render(
      createElement(Component, {
        client,
        machineId: "m1",
        projectId: "p1",
        projects,
        shellState: { hostOnline: true, unreachable: false, aiStopped: false },
        active: true,
        onNavigate,
        ...extra,
      }),
    ),
  );
  await flush();
  return { onNavigate };
}

it("opens Media by default, edits and deletes an item, and keeps Google AI collapsed until opened", async () => {
  const fake = fakeClient({ "library.update": () => item, "library.delete": () => ({}) });
  await mount(fake.client);
  expect(element.textContent).toContain("Cover");
  expect(studio.mounted).toBe(false);

  await click(button("Edit Cover"));
  await type(field("Name"), "Front");
  await click(button("Save", dialog()!));
  expect(fake.inputs("library.update")).toEqual([{ id: "m1", name: "Front", tags: ["brand"] }]);

  await click(button("Delete Cover"));
  expect(fake.inputs("library.delete")).toEqual([]);
  expect(dialog()!.textContent).toContain("Posts that already use this file keep it.");
  await click(button("Delete", dialog()!));
  expect(fake.inputs("library.delete")).toEqual([{ id: "m1" }]);

  // Expanding Google AI mounts StudioSettingsSection lazily.
  await click(element.querySelector("summary")!);
  expect(studio.mounted).toBe(true);
});

it("saves a renamed account set without stored platform options and keeps edits on failure", async () => {
  let fail = true;
  const fake = fakeClient({
    "sets.save": () => {
      if (fail) throw new Error("The set changed.");
      return set;
    },
  });
  await mount(fake.client, { target: { view: "library", librarySection: "sets" } });
  expect(element.textContent).toContain("1 no longer available");

  await click(button("Edit Weekly"));
  await type(field("Name"), "Monday");
  await click(field("Account that is no longer available"));
  await click(field("Shop"));
  await click(button("Save", dialog()!));

  const input = { id: "set1", name: "Monday", accountIds: ["a1", "a2"], signatureId: "s1" };
  expect(fake.inputs("sets.save")).toEqual([input]);
  expect(dialog()!.textContent).toContain("The account set could not be saved.");
  expect(field("Name").value).toBe("Monday");

  fail = false;
  await click(button("Save", dialog()!));
  expect(fake.inputs("sets.save")).toEqual([input, input]);
  expect(dialog()).toBeNull();
});

it("shows Connect account empty state in Account sets when zero accounts exist and omits Google AI", async () => {
  const fake = fakeClient({ "sets.list": () => [] }, []);
  const { onNavigate } = await mount(fake.client, {
    target: { view: "library", librarySection: "sets" },
  });
  expect(element.textContent).toContain("No accounts yet");
  expect(element.textContent).not.toContain("Google AI");
  await click(button("Connect account"));
  expect(onNavigate).toHaveBeenCalledWith("accounts", { connect: true });
});

it("places active clip jobs above the form, finished jobs below with Open in Media, and explains silent videos", async () => {
  const fake = fakeClient({
    "clips.list": () => [
      {
        id: "active-1",
        name: "Running video",
        source: { kind: "video", uploadId: "u1" },
        options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
        status: "rendering",
        progress: 50,
        clips: [],
        engine: "local",
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: "done-1",
        name: "Finished webinar",
        source: { kind: "video", uploadId: "u2" },
        options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
        status: "done",
        progress: 100,
        clips: [{ libraryItemId: "c1", title: "Clip one", startSeconds: 10, endSeconds: 40 }],
        engine: "local",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "failed-1",
        name: "Silent video",
        source: { kind: "video", uploadId: "u3" },
        options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
        status: "failed",
        progress: 0,
        error: "The video has no sound.",
        clips: [],
        engine: "local",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  await mount(fake.client, { target: { view: "library", librarySection: "clips" } });
  const text = element.textContent ?? "";
  expect(text).not.toContain("Google AI");
  expect(text).toContain("This video has no sound, so clips could not be chosen.");
  expect(text.indexOf("Running video")).toBeLessThan(text.indexOf("Create clips"));
  expect(text.indexOf("Create clips")).toBeLessThan(text.indexOf("Finished webinar"));

  await click(button("Open in Media"));
  expect(element.textContent).toContain("Cover");
});

it("creates a signature and explains which automatic one it replaces", async () => {
  const fake = fakeClient({ "signatures.save": () => signature });
  await mount(fake.client, { projectId: undefined });
  await click(radio("Signatures"));
  await click(button("New signature"));
  await type(field("Name"), "Tags");
  await type(field("Text"), "#launch");
  await click(dialog()!.querySelector<HTMLElement>('[role="switch"]')!);
  expect(dialog()!.textContent).toContain("Links is no longer added automatically once you save.");
  await click(button("Save", dialog()!));
  expect(fake.inputs("signatures.save")).toEqual([
    { name: "Tags", text: "#launch", autoAdd: true },
  ]);
});

it("locks record writes while the Host is offline", async () => {
  const fake = fakeClient();
  await mount(fake.client, {
    target: { view: "library", librarySection: "sets" },
    shellState: { hostOnline: false, unreachable: false, aiStopped: false },
  });
  expect(element.textContent).toContain("Weekly");
  for (const label of ["New set", "Edit Weekly", "Delete Weekly"])
    expect(
      button(label).disabled || button(label).getAttribute("aria-disabled") === "true",
      label,
    ).toBe(true);
});

it("isolates the clip form per Host and project and preserves it when switching to Media and back", async () => {
  const videoA = {
    id: "vid-a",
    name: "Project A webinar",
    projectId: "p1",
    media: { kind: "video", uploadId: "u-a" },
    source: "upload",
    tags: [],
    durationSeconds: 300,
    createdAt: 1,
  };
  const videoB = {
    id: "vid-b",
    name: "Project B demo",
    projectId: "p2",
    media: { kind: "video", uploadId: "u-b" },
    source: "upload",
    tags: [],
    durationSeconds: 300,
    createdAt: 1,
  };
  const hostA = fakeClient({
    "library.list": (input) => ({
      items: input?.projectId === "p2" ? [videoB] : [videoA],
    }),
    "clips.create": () => ({
      id: "job-1",
      name: "Project A webinar",
      source: { kind: "video", uploadId: "u-a" },
      options: { count: 5, maxSeconds: 60, aspectRatio: "9:16", captions: true },
      status: "queued",
      progress: 0,
      clips: [],
      engine: "local",
      createdAt: 1,
      updatedAt: 1,
    }),
  });
  const hostB = fakeClient({
    "library.list": () => ({ items: [] }),
  });

  // Start on Host A, project p1, Clips tab; pick library video A and customize options.
  await mount(hostA.client, {
    projectId: "p1",
    target: { view: "library", librarySection: "clips" },
  });
  await click(radio("Library"));
  const picker = [...element.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    node.textContent?.includes("Choose a video"),
  )!;
  await click(picker);
  const optionA = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) =>
    node.textContent?.includes("Project A webinar"),
  )!;
  await click(optionA);
  await click(element.querySelector("summary")!);
  await type(field("Number of clips", element), "5");
  await type(field("Instructions (optional)", element), "Focus on project A pricing");

  // Switching to Media and back to Clips preserves the form.
  await click(radio("Media"));
  expect(element.textContent).toContain("Project A webinar");
  await click(radio("Clips"));
  expect(element.textContent).toContain("Project A webinar");
  expect(element.textContent).toContain("5 clips");
  expect(field("Instructions (optional)", element).value).toBe("Focus on project A pricing");

  const isDisabled = (node: HTMLButtonElement) =>
    node.disabled || node.getAttribute("aria-disabled") === "true";

  // Switching to project p2 on the same Host must isolate the form and never submit p1's source or text.
  await mount(hostA.client, { projectId: "p2" });
  expect(element.textContent).not.toContain("Project A webinar");
  expect(element.textContent).toContain("3 clips");
  expect(isDisabled(button("Create clips", element))).toBe(true);
  await click(button("Create clips", element));
  expect(hostA.inputs("clips.create")).toEqual([]);

  // Switching to another Host with project p1 also starts clean.
  await mount(hostB.client, { machineId: "m2", projectId: "p1" });
  expect(element.textContent).not.toContain("Project A webinar");
  expect(isDisabled(button("Create clips", element))).toBe(true);

  // Returning to Host A / project p1 restores p1's form intact.
  await mount(hostA.client, { machineId: "m1", projectId: "p1" });
  expect(element.textContent).toContain("Project A webinar");
  expect(element.textContent).toContain("5 clips");
  expect(field("Instructions (optional)", element).value).toBe("Focus on project A pricing");
});

it("keeps an in-flight clip request tied to its origin project when switching projects or tabs", async () => {
  let resolveCreate!: (job: Record<string, unknown>) => void;
  let rejectSecond!: (error: Error) => void;
  let createCalls = 0;
  const jobsByProject: Record<string, Record<string, unknown>[]> = { p1: [], p2: [] };
  const host = fakeClient({
    "clips.list": (input) => jobsByProject[String(input?.projectId ?? "")] ?? [],
    "clips.create": (input) =>
      new Promise((resolve, reject) => {
        createCalls += 1;
        if (createCalls === 1) {
          resolveCreate = (job) => {
            jobsByProject[String(input?.projectId ?? "")]?.push(job);
            resolve(job);
          };
        } else {
          rejectSecond = reject;
        }
      }),
  });

  await mount(host.client, {
    projectId: "p1",
    target: { view: "library", librarySection: "clips" },
  });
  const fileInput = element.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(fileInput, "files", {
    configurable: true,
    value: [new File([new Uint8Array(64)], "Talk A.mp4", { type: "video/mp4" })],
  });
  await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
  await click(element.querySelector("summary")!);
  await type(field("Instructions (optional)", element), "Cut A");
  await act(async () => button("Create clips", element).click());
  await flush();

  // Switch to project p2 while p1's clips.create is still in flight.
  await mount(host.client, { projectId: "p2" });
  expect(button("Create clips", element).getAttribute("aria-busy")).not.toBe("true");

  // Resolve p1's request while viewing p2: job must land in p1, never appear in p2.
  await act(async () =>
    resolveCreate({
      id: "job-a",
      name: "Talk A",
      source: { kind: "video", uploadId: "u-upload" },
      options: { count: 3, maxSeconds: 60, aspectRatio: "9:16", captions: true },
      status: "queued",
      progress: 0,
      clips: [],
      engine: "local",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  await flush();
  expect(host.inputs("clips.create")).toEqual([
    expect.objectContaining({
      projectId: "p1",
      name: "Talk A",
      options: expect.objectContaining({ instructions: "Cut A" }),
    }),
  ]);
  expect(element.textContent).not.toContain("Talk A");

  // Returning to p1 shows the job and cleared file; failing while on Media clears pending and shows error on return.
  await mount(host.client, { projectId: "p1" });
  expect(element.textContent).toContain("Talk A");

  const nextInput = element.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(nextInput, "files", {
    configurable: true,
    value: [new File([new Uint8Array(64)], "Talk A2.mp4", { type: "video/mp4" })],
  });
  await act(async () => nextInput.dispatchEvent(new Event("change", { bubbles: true })));
  await act(async () => button("Create clips", element).click());
  await flush();
  await click(radio("Media"));
  await act(async () => rejectSecond(new Error("10 clip jobs are waiting.")));
  await flush();
  await click(radio("Clips"));
  expect(element.textContent).toContain("10 clip jobs are waiting.");
  expect(
    button("Create clips", element).disabled ||
      button("Create clips", element).getAttribute("aria-disabled") === "true",
  ).toBe(false);
});

it("waits for accounts to load and shows a failed accounts read with Retry instead of No accounts yet", async () => {
  let resolveAccounts!: (value: { snapshot?: { accounts: SocialAccount[] } }) => void;
  let rejectAccounts!: (error: Error) => void;
  let attempt = 0;
  const fake = fakeClient(
    { "sets.list": () => [] },
    () =>
      new Promise((resolve, reject) => {
        attempt += 1;
        if (attempt === 1) {
          resolveAccounts = resolve;
          rejectAccounts = reject;
        } else {
          resolve({ snapshot: { accounts: [account("a1", "Studio")] } });
        }
      }),
  );

  // While accounts are still loading, never show "No accounts yet".
  await mount(fake.client, { target: { view: "library", librarySection: "sets" } });
  expect(element.textContent).not.toContain("No accounts yet");
  expect(element.textContent).not.toContain("Connect account");
  expect(element.querySelector('[aria-busy="true"]')).not.toBeNull();

  // When accounts fail to load, show an error with Retry instead of "No accounts yet".
  await act(async () => rejectAccounts(new Error("Host busy")));
  await flush();
  expect(element.textContent).not.toContain("No accounts yet");
  expect(element.textContent).not.toContain("Connect account");
  expect(element.textContent).toContain("Could not load the accounts.");
  expect(button("Try again", element)).toBeDefined();

  // Clicking Try again recovers and reveals the real empty state for connected accounts.
  await click(button("Try again", element));
  expect(element.textContent).toContain("No account sets yet");
  expect(element.textContent).not.toContain("Could not load the accounts.");
  void resolveAccounts;
});
