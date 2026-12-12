// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadVoiceSettings, saveVoiceSettings } from "../../voice/model/voiceSettings";
const state = vi.hoisted(() => ({
  environmentId: "host-a" as string | null,
  request: vi.fn(),
  close: vi.fn(),
  configured: vi.fn(),
  keepAwake: undefined as
    | { supported: boolean; requested: boolean; active: boolean; error?: string }
    | undefined,
  profile: {
    version: 3,
    name: "Owner assistant",
    dailyTokenBudget: 200000,
    setupComplete: false,
    execution: null as Record<string, unknown> | null,
    autonomy: "report",
    confirmJobs: false as boolean | undefined,
    planApproval: "large" as string | undefined,
    allowRoutineQuestions: false as boolean | undefined,
    permissionLevel: undefined as string | undefined,
    voiceSetupComplete: false,
  },
}));
vi.mock("../../../shared/ui/settings", async () => {
  const { createElement } = await import("react");
  return {
    Row: ({ label, description, info, children }: any) =>
      createElement(
        "div",
        { role: "group", "aria-label": label },
        createElement("span", null, label),
        description ? createElement("p", null, description) : null,
        info,
        children,
      ),
    Group: ({ title, info, action, children }: any) =>
      createElement("section", null, createElement("h2", null, title), info, action, children),
  };
});
vi.mock("../model/assistantClient", () => ({
  useAssistantSnapshot: () => ({
    snapshot: {
      profile: state.profile,
      keepAwake: state.keepAwake,
      capabilities: { observationTasks: false },
    },
    environmentId: state.environmentId,
    loading: false,
    error: "",
    refresh: vi.fn(),
  }),
  assistantRequest: state.request,
}));
vi.mock("./AssistantProfileFields", () => ({
  AssistantProfileFields: ({
    section,
    value,
    onChange,
  }: {
    section: string;
    value: Record<string, unknown>;
    onChange: (patch: Record<string, unknown>) => void;
  }) =>
    section === "identity"
      ? createElement(
          "div",
          { "data-section": section },
          createElement("input", {
            "aria-label": "Assistant name",
            value: String(value.name ?? ""),
            onChange: (event: { currentTarget: HTMLInputElement }) =>
              onChange({ name: event.currentTarget.value }),
          }),
          createElement(
            "button",
            { type: "button", onClick: () => onChange({ name: "Renamed assistant" }) },
            "Fixture rename",
          ),
        )
      : createElement("div", { "data-section": section }),
}));
vi.mock("../../voice/ui/VoiceSetupSteps", () => ({
  VoiceSetupSteps: ({
    step,
    onValidChange,
  }: {
    step: string;
    onValidChange: (valid: boolean) => void;
  }) => createElement("button", { onClick: () => onValidChange(true) }, `Verify ${step}`),
}));
vi.mock("../../voice/model/voicePersona", () => ({ loadVoicePersona: () => ({ rules: "" }) }));
vi.mock("../../../shared/i18n", () => ({
  t: (key: string) => key,
  useT: () => (key: string) => key,
  useLocale: () => "en",
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat("en", options).format(value),
  translateAt: (_locale: string, key: string) => key,
}));
import { AssistantSetup } from "./AssistantSetup";
let root: Root, container: HTMLDivElement;
const key = "bycoda.assistant.setup-draft";
const draft = (environmentId?: string) => ({
  step: "review",
  environmentId,
  patch: {
    ...state.profile,
    idleMinutes: 15,
    awayMinutes: 90,
    activeStart: 22,
    activeEnd: 6,
    nudgeLimit: 0,
    chiefWakeLimit: 12,
    notificationAway: "none",
  },
  rules: "Keep replies concise",
});
// #784: the draft is written by a debounced writer; pagehide flushes it so tests read storage now.
function flushDraft() {
  window.dispatchEvent(new Event("pagehide"));
}
async function render(voice = false, onConfigured = state.configured) {
  await act(() =>
    root.render(
      createElement(AssistantSetup, {
        onClose: state.close,
        onConfigured,
        voice,
      }),
    ),
  );
  flushDraft();
}
function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === label || button.getAttribute("aria-label") === label,
  )!;
}
// A blocked control with a reason stays focusable, so it is aria-disabled rather than disabled.
const blocked = (node: HTMLButtonElement) =>
  node.disabled || node.getAttribute("aria-disabled") === "true";
async function click(label: string) {
  await act(() => button(label).click());
  flushDraft();
}
async function start() {
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Start")!
      .click();
    await Promise.resolve();
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  state.environmentId = "host-a";
  state.profile.name = "Owner assistant";
  state.profile.dailyTokenBudget = 200000;
  state.profile.setupComplete = false;
  state.profile.execution = null;
  state.profile.autonomy = "report";
  state.profile.confirmJobs = false;
  state.profile.planApproval = "large";
  state.profile.allowRoutineQuestions = false;
  state.profile.permissionLevel = undefined;
  state.keepAwake = undefined;
  state.request.mockReset();
  state.close.mockReset();
  state.configured.mockReset();
  state.request.mockImplementation(async (input) =>
    input.op === "profile.update"
      ? { profile: { ...state.profile, ...input.patch, setupComplete: true } }
      : { memory: { id: "rule" } },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
it("binds an unattempted legacy draft to the observed Host and forwards reviewed policy values", async () => {
  localStorage.setItem(key, JSON.stringify(draft()));
  await render();
  expect(JSON.parse(localStorage.getItem(key)!).environmentId).toBe("host-a");
  await start();
  expect(state.request).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ op: "memory.save", text: "Keep replies concise" }),
    "host-a",
  );
  expect(state.request).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      op: "profile.update",
      expectedVersion: 3,
      patch: expect.objectContaining({
        idleMinutes: 15,
        awayMinutes: 90,
        nudgeLimit: 0,
        chiefWakeLimit: 12,
        activeStart: 22,
        activeEnd: 6,
        notificationAway: "none",
      }),
    }),
    "host-a",
  );
  // No second dialog: a successful Start closes setup, notifies onConfigured and clears the draft.
  expect(state.close).toHaveBeenCalledOnce();
  expect(state.configured).toHaveBeenCalledExactlyOnceWith({ firstSetup: true, voice: false });
  expect(document.body.textContent).not.toContain("Ready for 24/7");
  expect(localStorage.getItem(key)).toBeNull();
});
it("refuses to finish an original Host draft against replacement cloned profile IDs", async () => {
  localStorage.setItem(key, JSON.stringify(draft("host-a")));
  state.environmentId = "host-b";
  await render();
  await start();
  expect(state.request).not.toHaveBeenCalled();
  expect(state.close).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(
    "The original setup Host is unavailable. Your draft is kept.",
  );
  expect(JSON.parse(localStorage.getItem(key)!).environmentId).toBe("host-a");
});
it("stops between rule and profile writes if the Host changes while a rule acknowledgement is pending", async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((done) => {
    resolve = done;
  });
  state.request.mockReturnValue(pending);
  localStorage.setItem(key, JSON.stringify(draft("host-a")));
  await render();
  await start();
  expect(state.request).toHaveBeenCalledTimes(1);
  state.environmentId = "host-b";
  await render();
  await act(() => resolve({ memory: { id: "rule" } }));
  expect(state.request).toHaveBeenCalledTimes(1);
  expect(state.request.mock.calls[0][1]).toBe("host-a");
  expect(state.close).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toContain("Keep replies concise");
});
it("makes no setup write without a verified Host identity", async () => {
  state.environmentId = null;
  localStorage.setItem(key, JSON.stringify(draft()));
  await render();
  await start();
  expect(state.request).not.toHaveBeenCalled();
});
it("shows one voice check per step and finishes without preview or microphone verification", async () => {
  localStorage.setItem(key, JSON.stringify({ ...draft("host-a"), step: "identity" }));
  await render(true);
  const titles = ["Identity", "Voice provider", "Speaker", "Microphone", "Review"];
  for (let step = 0; step < titles.length; step++) {
    const dialog = document.querySelector('[role="dialog"]')!;
    const heading = document.getElementById(dialog.getAttribute("aria-labelledby")!);
    expect(heading?.textContent).toBe("Voice setup");
    expect(dialog.querySelector('[aria-current="step"]')?.textContent).toContain(titles[step]);
    expect(dialog.querySelectorAll("h2")).toHaveLength(1);
    expect(dialog.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(key)!).rules).toBe("Keep replies concise");
    if (titles[step] === "Voice provider") {
      expect(blocked(button("Next"))).toBe(true);
      expect(document.body.textContent).not.toContain("Verify microphone");
      await click("Verify provider");
    }
    if (titles[step] === "Speaker" || titles[step] === "Microphone") {
      expect(blocked(button("Next"))).toBe(false);
      expect(document.body.textContent).toContain("Optional");
    }
    if (step < titles.length - 1) await click("Next");
  }
  expect(state.request).not.toHaveBeenCalled();
  expect(blocked(button("Start"))).toBe(false);
  await start();
  expect(state.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "profile.update",
      patch: expect.objectContaining({ voiceSetupComplete: true }),
    }),
    "host-a",
  );
});
it("adds voice to a configured assistant without rewriting the saved profile or its rules", async () => {
  state.profile.setupComplete = true;
  localStorage.setItem(key, JSON.stringify({ ...draft("host-a"), step: "voice" }));
  await render(true);
  expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Voice provider");
  await click("Verify provider");
  await click("Next");
  await click("Next");
  await click("Next");
  await start();
  expect(state.request).toHaveBeenCalledExactlyOnceWith(
    { op: "profile.update", expectedVersion: 3, patch: { voiceSetupComplete: true } },
    "host-a",
  );
  expect(state.configured).toHaveBeenCalledExactlyOnceWith({ firstSetup: false, voice: true });
});
it("requires fresh voice verification when reopening a persisted Review draft", async () => {
  localStorage.setItem(key, JSON.stringify(draft("host-a")));
  await render(true);
  expect(blocked(button("Start"))).toBe(true);
  expect(document.body.textContent).not.toContain("Set up voice");
  expect(state.request).not.toHaveBeenCalled();
});
it("retains the provider check after changing the speaker but invalidates it after changing providers", async () => {
  saveVoiceSettings({ ...loadVoiceSettings(), mode: "local", natural: true, engine: "supertonic" });
  localStorage.setItem(key, JSON.stringify({ ...draft("host-a"), step: "voice" }));
  await render(true);
  await click("Verify provider");
  await click("Next");
  await click("Next");
  await click("Next");
  expect(blocked(button("Start"))).toBe(false);
  const settings = loadVoiceSettings();
  await act(async () =>
    saveVoiceSettings({ ...settings, speakers: { ...settings.speakers, supertonic: "F2" } }),
  );
  expect(blocked(button("Start"))).toBe(false);
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), mode: "grok" }));
  expect(blocked(button("Start"))).toBe(true);
  expect(state.request).not.toHaveBeenCalled();
});
it("offers a usable fresh budget without writing or changing its authority choices", async () => {
  state.profile.dailyTokenBudget = 0;
  await render();
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.patch.dailyTokenBudget).toBe(1_000_000);
  expect(saved.patch.autonomy).toBe("report");
  expect(saved.patch.execution).toBeNull();
  expect(state.request).not.toHaveBeenCalled();
});
it.each([0, 5, 19_999, 20_000, 275000])(
  "replaces only a draft budget below the minimum, here %s",
  async (budget) => {
    const retained = draft("host-a");
    retained.patch.dailyTokenBudget = budget;
    localStorage.setItem(key, JSON.stringify(retained));
    await render();
    expect(JSON.parse(localStorage.getItem(key)!).patch.dailyTokenBudget).toBe(
      budget < 20_000 ? 1_000_000 : budget,
    );
    expect(JSON.parse(localStorage.getItem(key)!).rules).toBe(retained.rules);
    expect(state.request).not.toHaveBeenCalled();
  },
);
it("gives a completed profile with a zero budget a usable one, so quick setup can finish", async () => {
  const retained = draft("host-a");
  retained.patch.dailyTokenBudget = 0;
  retained.patch.setupComplete = true;
  localStorage.setItem(key, JSON.stringify(retained));
  await render();
  expect(JSON.parse(localStorage.getItem(key)!).patch.dailyTokenBudget).toBe(1_000_000);
});
it("runs core setup as one identity screen with safe starting defaults and no work-mode controls", async () => {
  await render();
  expect(document.querySelector('[aria-current="step"]')).toBeNull();
  expect(document.querySelector('[data-section="identity"]')).not.toBeNull();
  expect(document.querySelector('[data-section="workmode"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Next");
  expect(document.body.textContent).not.toContain("Back");
  expect(blocked(button("Set up with AI"))).toBe(false);
  expect(document.querySelector("textarea")).toBeNull();
  // Safe starting defaults are applied up front without granting execution or standing permissions.
  const saved = JSON.parse(localStorage.getItem(key)!).patch;
  expect(saved).toMatchObject({
    autonomy: "report",
    planApproval: "always",
    confirmJobs: true,
    allowRoutineQuestions: false,
    execution: null,
  });
  expect(blocked(button("Start"))).toBe(false);
  await start();
  expect(state.request).toHaveBeenCalledWith(
    expect.objectContaining({
      op: "profile.update",
      patch: expect.objectContaining({
        autonomy: "report",
        planApproval: "always",
        confirmJobs: true,
        allowRoutineQuestions: false,
        execution: null,
        setupComplete: true,
        enabled: true,
      }),
    }),
    "host-a",
  );
  expect(state.configured).toHaveBeenCalledExactlyOnceWith({ firstSetup: true, voice: false });
});
it("does not silently upgrade privileges or reset pre-configured access on first setup", async () => {
  const existingExecution = {
    harness: "claude",
    model: "claude:owner-worker",
    modelSettings: { effort: "high" },
    runtimeMode: "full-access",
    maxRunMinutes: 45,
  };
  state.profile.autonomy = "chief";
  state.profile.confirmJobs = false;
  state.profile.planApproval = "never";
  state.profile.allowRoutineQuestions = true;
  state.profile.execution = existingExecution;
  state.profile.permissionLevel = "everything";
  await render();
  const saved = JSON.parse(localStorage.getItem(key)!).patch;
  expect(saved).toMatchObject({
    autonomy: "chief",
    confirmJobs: false,
    planApproval: "never",
    allowRoutineQuestions: true,
    execution: existingExecution,
  });
  await start();
  const updateCall = state.request.mock.calls.find(([input]) => input.op === "profile.update");
  expect(updateCall?.[0].patch).toMatchObject({
    autonomy: "chief",
    confirmJobs: false,
    planApproval: "never",
    allowRoutineQuestions: true,
    execution: existingExecution,
  });
  expect(Object.prototype.hasOwnProperty.call(updateCall?.[0].patch, "permissionLevel")).toBe(
    false,
  );
});
it("never overwrites current job grants when an existing user edits identity in quick setup", async () => {
  const currentExecution = {
    harness: "codex",
    model: "codex:owner-worker",
    modelSettings: { effort: "high" },
    runtimeMode: "full-access",
    maxRunMinutes: 45,
  };
  state.profile.setupComplete = true;
  state.profile.autonomy = "chief";
  state.profile.confirmJobs = false;
  state.profile.planApproval = "never";
  state.profile.allowRoutineQuestions = true;
  state.profile.execution = currentExecution;
  // Even a stale draft with conflicting job grants must not overwrite current grants on Start.
  localStorage.setItem(
    key,
    JSON.stringify({
      ...draft("host-a"),
      step: "workmode",
      patch: {
        ...state.profile,
        autonomy: "report",
        confirmJobs: true,
        planApproval: "always",
        allowRoutineQuestions: false,
        execution: null,
        permissionLevel: "ask",
      },
    }),
  );
  await render();
  await click("Fixture rename");
  await start();
  const updateCall = state.request.mock.calls.find(([input]) => input.op === "profile.update");
  expect(updateCall?.[0].patch.name).toBe("Renamed assistant");
  for (const field of [
    "execution",
    "chiefExecution",
    "replyExecution",
    "planningExecution",
    "autonomy",
    "allowRoutineQuestions",
    "confirmJobs",
    "planApproval",
    "permissionLevel",
    "permissionProjectIds",
    "criticalExclusions",
  ]) {
    expect(Object.prototype.hasOwnProperty.call(updateCall?.[0].patch, field)).toBe(false);
  }
  expect(state.configured).toHaveBeenCalledExactlyOnceWith({ firstSetup: false, voice: false });
});
it("does not invoke onConfigured when setup is closed without saving or save fails", async () => {
  state.request.mockRejectedValueOnce(new Error("Fixture save unavailable"));
  await render();
  await start();
  expect(state.configured).not.toHaveBeenCalled();
  await click("Close");
  expect(state.close).toHaveBeenCalledOnce();
  expect(state.configured).not.toHaveBeenCalled();
});
it("keeps reviewed values and rules after a failed save and retries against the same Host", async () => {
  localStorage.setItem(key, JSON.stringify(draft("host-a")));
  state.request.mockRejectedValueOnce(new Error("Fixture save unavailable"));
  await render();
  await start();
  expect(document.body.textContent).toContain("Could not save assistant setup.");
  expect(document.body.textContent).not.toContain("Fixture save unavailable");
  await click("Details");
  expect(document.body.textContent).toContain("Fixture save unavailable");
  await click("Details");
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft("host-a"));
  expect(state.close).not.toHaveBeenCalled();
  await start();
  expect(state.request.mock.calls.every((call) => call[1] === "host-a")).toBe(true);
  expect(state.close).toHaveBeenCalledOnce();
});
it.each(["jobs", "chief"])(
  "does not activate an old %s grant or its worker on first setup",
  async (autonomy) => {
    localStorage.setItem(
      key,
      JSON.stringify({
        ...draft("host-a"),
        patch: {
          ...state.profile,
          autonomy,
          execution:
            autonomy === "jobs"
              ? null
              : { harness: "codex", model: "codex:old", runtimeMode: "full-access" },
          confirmJobs: false,
          planApproval: "never",
        },
      }),
    );
    await render();
    await start();
    expect(state.request).toHaveBeenCalledWith(
      expect.objectContaining({
        op: "profile.update",
        patch: expect.objectContaining({
          autonomy: "report",
          execution: null,
          confirmJobs: true,
          planApproval: "always",
        }),
      }),
      "host-a",
    );
  },
);
it("does not materialize a completed profile's null choice", async () => {
  state.profile.setupComplete = true;
  localStorage.setItem(
    key,
    JSON.stringify({
      ...draft("host-a"),
      patch: { ...state.profile, autonomy: "jobs", execution: null },
    }),
  );
  await render();
  await start();
  const completedUpdate = state.request.mock.calls.find(([input]) => input.op === "profile.update");
  expect(completedUpdate).toBeTruthy();
  expect(Object.prototype.hasOwnProperty.call(completedUpdate![0].patch, "execution")).toBe(false);
  expect(Object.prototype.hasOwnProperty.call(completedUpdate![0].patch, "autonomy")).toBe(false);
});
it("hides confirmed sleep prevention off while retaining unknown, pending, active and errors", async () => {
  localStorage.setItem(key, JSON.stringify({ ...draft("host-a"), step: "presence" }));
  await render(true);
  expect(document.body.textContent).toContain("Sleep prevention status unavailable");
  state.keepAwake = { supported: true, requested: false, active: false };
  await render(true);
  expect(document.body.textContent).not.toContain("Sleep prevention is off");
  expect(document.body.textContent).not.toContain("Sleep prevention status unavailable");
  state.keepAwake = { supported: true, requested: true, active: false };
  await render(true);
  expect(document.body.textContent).toContain("Waiting to prevent sleep");
  state.keepAwake = { supported: true, requested: true, active: true };
  await render(true);
  expect(document.body.textContent).toContain("Keeping this computer awake");
  state.keepAwake = {
    supported: true,
    requested: false,
    active: false,
    error: "Fixture native failure",
  };
  await render(true);
  expect(document.querySelector("[data-assistant-keep-awake]")?.getAttribute("role")).toBe("alert");
  // The raw native failure sits behind the Details popover, which opens above the dialog.
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  await act(async () => trigger?.click());
  expect([...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent).toContain(
    "Fixture native failure",
  );
});

it.each([
  [0, "identity"],
  [1, "identity"],
  [2, "voice"],
  [3, "voice"],
  [4, "voice"],
  [5, "identity"],
  [6, "presence"],
  [7, "presence"],
  [8, "presence"],
  [9, "review"],
  ["workmode", "presence"],
])("migrates legacy step %s to %s without losing the draft", async (legacy, step) => {
  const saved = { ...draft("host-a"), step: legacy };
  localStorage.setItem(key, JSON.stringify(saved));
  await render(true);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...saved, step });
  expect(state.request).not.toHaveBeenCalled();
  expect(document.querySelector('[data-section="workmode"]')).toBeNull();
  if (step === "voice") expect(blocked(button("Next"))).toBe(true);
});

it("migrates a legacy detailed voice draft cleanly to presence and review without a workmode step", async () => {
  const saved = { ...draft("host-a"), step: "workmode", detailedVoice: true };
  localStorage.setItem(key, JSON.stringify(saved));
  await render(true);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector('[aria-current="step"]')?.textContent).toContain(
    "Presence and hours",
  );
  expect(dialog.textContent).not.toContain("Work mode");
  expect(document.querySelector('[data-section="workmode"]')).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...saved, step: "presence" });
  await click("Back");
  expect(dialog.querySelector('[aria-current="step"]')?.textContent).toContain("Microphone");
  await click("Back");
  await click("Back");
  await click("Verify provider");
  await click("Next");
  await click("Next");
  await click("Next");
  expect(dialog.querySelector('[aria-current="step"]')?.textContent).toContain(
    "Presence and hours",
  );
  await click("Next");
  expect(dialog.querySelector('[aria-current="step"]')?.textContent).toContain("Review");
  await start();
  expect(state.configured).toHaveBeenCalledExactlyOnceWith({ firstSetup: true, voice: true });
});
