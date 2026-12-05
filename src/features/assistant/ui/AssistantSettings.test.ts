// @vitest-environment happy-dom
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
vi.mock("../../settings/public/modelsSettingsLink", () => ({ openModelsSettings: vi.fn() }));
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssistantSettings } from "./AssistantSettings";
import { assistantAccessPatch } from "./settings/assistantAccess";

const mock = vi.hoisted(() => ({
  calls: [] as string[],
  failProject: false,
  full: false,
  request: vi.fn(),
  /** What the native `assistant_consent_get` returns for the selected Host. */
  grant: null as Record<string, unknown> | null,
  readFails: false,
  consentSets: [] as Record<string, unknown>[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown>) => {
    if (command === "assistant_consent_get") {
      if (mock.readFails) throw new Error("native unavailable");
      return mock.grant;
    }
    if (command === "assistant_consent_set") {
      mock.consentSets.push(args);
      return {
        revision: Number(args.expectedRevision) + 1,
        active: true,
        permissionLevel: args.permissionLevel,
        projectIds: args.projectIds,
        criticalExclusions: args.criticalExclusions,
      };
    }
    throw new Error(`Unexpected native command ${command}`);
  },
}));

vi.mock("../../../shared/ui/settings", async () => {
  const { createElement } = await import("react");
  const { SettingsSaveBar } = await import("../../../shared/ui/settings/SettingsSaveBar");
  const { useLeaveGuard } = await import("../../../shared/ui/settings/useLeaveGuard");
  return {
    SettingsSaveBar,
    useLeaveGuard,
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
      createElement(
        "section",
        null,
        title ? createElement("h2", null, title) : null,
        info,
        action,
        children,
      ),
  };
});
vi.mock("../../../shared/i18n", () => ({
  formatNumber: (value: number) => value.toLocaleString(),
  formatDate: (value: number | Date, options?: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", options).format(value),
  t: (key: string, params?: Record<string, unknown>) =>
    key.replace(/\{(p\d+)\}/g, (_, name) => String(params?.[name] ?? `{${name}}`)),
  useT: () => (key: string) => key,
  useLocale: () => "en",
  translateAt: (_locale: string, key: string) => key,
}));
vi.mock("./AssistantProfileFields", async () => {
  const { createElement } = await import("react");
  return {
    AssistantProfileFields: ({ section, onChange }: any) =>
      section === "identity"
        ? createElement(
            "button",
            { type: "button", onClick: () => onChange({ name: "Ada" }) },
            "Rename assistant",
          )
        : createElement("i", { "data-profile-section": section }),
  };
});
vi.mock("./AssistantPresenceStatus", () => ({ AssistantPresenceStatus: () => null }));
vi.mock("./AssistantKeepAwakeStatus", () => ({
  AssistantKeepAwakeStatus: () => null,
  keepAwakeLabel: () => "",
}));
vi.mock("./settings/AssistantUsageSettings", () => ({
  AssistantRetentionField: () => null,
}));
vi.mock("./ManualSessionSupervision", async () => {
  const { createElement, useEffect, useState } = await import("react");
  return {
    ManualSessionSupervision: ({ saveRef, onDraftStateChange }: any) => {
      const [dirty, setDirty] = useState(false);
      useEffect(() => {
        onDraftStateChange?.({ dirty, pending: false });
      }, [dirty, onDraftStateChange]);
      useEffect(() => {
        saveRef.current = async () => {
          mock.calls.push("project");
          if (mock.failProject) throw new Error("Project scope save failed");
          setDirty(false);
        };
      });
      return createElement(
        "button",
        { type: "button", onClick: () => setDirty(true) },
        "Change project scope",
      );
    },
  };
});
vi.mock("../../host-tools/DesktopControlSettings", async () => {
  const { createElement, useEffect, useState } = await import("react");
  return {
    DesktopControlSettings: ({
      saveRef,
      accessRef,
      onDraftStateChange,
      showPermissionControls,
    }: any) => {
      const [full, setFull] = useState(mock.full);
      const [dirty, setDirty] = useState(false);
      useEffect(() => {
        onDraftStateChange?.({
          dirty,
          pending: false,
          access: {
            enabled: true,
            permissionMode: full ? "full" : "ask",
            allowPhysicalInput: true,
          },
        });
      }, [dirty, full, onDraftStateChange]);
      useEffect(() => {
        accessRef.current = (choice: string) => {
          setFull(choice === "full");
          setDirty(true);
        };
        saveRef.current = async () => {
          mock.calls.push("computer");
          setDirty(false);
        };
      });
      return createElement(
        "button",
        {
          type: "button",
          "data-individual-controls": showPermissionControls,
          onClick: () => setDirty(true),
        },
        "Change computer controls",
      );
    },
  };
});

vi.mock("./settings/folders/AssistantFoldersSettings", async () => {
  const { createElement, useEffect, useState } = await import("react");
  return {
    // Like the real section, it shows its own save error inline and rethrows it.
    AssistantFoldersSettings: ({
      saveRef,
      accessRef,
      onDraftStateChange,
      showPermissionControls,
    }: any) => {
      const [full, setFull] = useState(mock.full);
      const [dirty, setDirty] = useState(false);
      const [error, setError] = useState("");
      useEffect(() => {
        onDraftStateChange?.({
          dirty,
          pending: false,
          runWithoutAsking: full,
          allowChangesWithoutAsking: full,
        });
      }, [dirty, full, onDraftStateChange]);
      useEffect(() => {
        accessRef.current = (value: boolean) => {
          setFull(value);
          setDirty(true);
        };
        saveRef.current = async () => {
          mock.calls.push("folders");
          setError("Folder rejected");
          throw new Error("Folder rejected");
        };
      });
      return createElement(
        "div",
        { "data-individual-controls": showPermissionControls },
        createElement("button", { type: "button", onClick: () => setDirty(true) }, "Add folder"),
        error ? createElement("p", null, error) : null,
      );
    },
  };
});

let root: Root | undefined;
let container: HTMLDivElement;

function snapshot() {
  return {
    profile: {
      version: 3,
      name: "Emir",
      setupComplete: true,
      ...(mock.full
        ? assistantAccessPatch(
            {
              execution: {
                harness: "codex",
                model: "gpt-6",
                runtimeMode: "supervised",
                modelSettings: {},
                maxRunMinutes: 60,
              },
            },
            "full",
          )
        : {}),
    },
    capabilities: {},
    conversationRetentionDays: 0,
    usage: {},
    keepAwake: {},
  } as any;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.calls = [];
  mock.failProject = false;
  mock.full = false;
  mock.grant = null;
  mock.readFails = false;
  mock.consentSets = [];
  mock.request = vi.fn(async (input: any) => {
    if (input.op === "profile.update") {
      mock.calls.push("profile");
      return {
        profile: { ...snapshot().profile, ...input.patch, version: input.expectedVersion + 1 },
      };
    }
    return { ok: true };
  });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function render(makeSnapshot: () => any = snapshot) {
  const onClose = vi.fn();
  const onSetup = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(AssistantSettings, {
        environmentId: "settings-fixture",
        request: mock.request as any,
        snapshot: makeSnapshot(),
        manual: {} as any,
        projects: [],
        onClose,
        onSetup,
      }),
    ),
  );
  return { onClose, onSetup };
}

function control(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) =>
      element.getAttribute("aria-label") === label || element.textContent?.trim() === label,
  );
}

async function press(label: string) {
  const button = control(label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

function accessPresets() {
  return document.querySelector<HTMLButtonElement>('button[aria-label^="Access presets:"]')!;
}

async function chooseAccessPreset(label: string) {
  await act(async () => accessPresets().click());
  await press(label);
}

function accessDetails() {
  return [...page("access").querySelectorAll("details")].find((element) =>
    element.querySelector("summary")?.textContent?.startsWith("Customize access"),
  )!;
}

async function setAccessDetails(open: boolean) {
  const details = accessDetails();
  await act(async () => {
    details.open = open;
    details.dispatchEvent(new Event("toggle"));
  });
}

function footerText() {
  return document.querySelector("footer")?.textContent ?? "";
}

it("keeps one footer row with a disabled Save until any section is dirty", async () => {
  await render();
  const save = control("Save")!;
  expect(save.disabled).toBe(true);
  expect(save.textContent).toBe("Save");
  expect(footerText()).toContain("Quick setup");
  expect(footerText()).not.toContain("Saved");
  await press("Change project scope");
  expect(control("Save")!.disabled).toBe(false);
  await press("Change computer controls");
  expect(control("Save")!.disabled).toBe(false);
});

it("saves profile, then project scope, then computer use, and shows Saved only after all succeed", async () => {
  await render();
  await press("Rename assistant");
  await press("Change project scope");
  await press("Change computer controls");
  await press("Save");
  expect(mock.calls).toEqual(["profile", "project", "computer"]);
  expect(footerText()).toContain("Saved");
  expect(control("Saved")!.textContent).toBe("Saved");
  expect(document.querySelector("footer")!.querySelectorAll("button")).toHaveLength(3);
  expect(
    document.querySelector("footer")!.querySelectorAll("[role=status]:not(.sr-only)"),
  ).toHaveLength(0);
  expect(footerText()).not.toContain("Discard unsaved changes?");
  expect(control("Saved")!.disabled).toBe(true);
});

it("stops at the first failing section, shows its error and leaves the later sections unsaved", async () => {
  mock.failProject = true;
  await render();
  await press("Rename assistant");
  await press("Change project scope");
  await press("Change computer controls");
  await press("Save");
  expect(mock.calls).toEqual(["profile", "project"]);
  expect(document.querySelector("footer")!.textContent).toContain("Project scope save failed");
  expect(footerText()).not.toContain("Saved");
  expect(control("Save")!.disabled).toBe(false);
});

it("shows a folder save error once, in its section, not again in the footer", async () => {
  await render();
  await press("Add folder");
  await press("Save");
  expect(mock.calls).toEqual(["folders"]);
  expect(document.body.textContent!.split("Folder rejected")).toHaveLength(2);
  expect(footerText()).not.toContain("Folder rejected");
  expect(footerText()).not.toContain("Saved");
});

it("keeps the save action busy until the Host confirms and never reports an unconfirmed save", async () => {
  let finish!: (value: unknown) => void;
  mock.request.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await press("Rename assistant");
  await press("Save");
  expect(control("Saving…")!.getAttribute("aria-busy")).toBe("true");
  expect(footerText()).not.toContain("Saved");
  await act(async () => finish({}));
  expect(footerText()).toContain("Saving settings could not be confirmed.");
  expect(footerText()).not.toContain("Saved");
  expect(control("Save")!.disabled).toBe(false);
});

it("asks to save, discard or keep editing before Quick setup leaves with unsaved changes", async () => {
  const { onSetup } = await render();
  await press("Change project scope");
  expect(footerText()).toContain("1 unsaved change");
  await press("Quick setup");
  expect(document.body.textContent).toContain("Save changes before leaving?");
  expect(document.body.textContent).toContain("Manual session supervision");
  await press("Keep editing");
  expect(onSetup).not.toHaveBeenCalled();
  expect(control("Save")).toBeDefined();
  await press("Quick setup");
  await press("Discard and leave");
  expect(onSetup).toHaveBeenCalledTimes(1);
});

it("leaves at once when nothing is unsaved", async () => {
  const { onSetup } = await render();
  await press("Quick setup");
  expect(onSetup).toHaveBeenCalledTimes(1);
});

it("clears the saved notice as soon as another section becomes dirty", async () => {
  await render();
  await press("Rename assistant");
  await press("Save");
  expect(footerText()).toContain("Saved");
  await press("Change computer controls");
  expect(footerText()).not.toContain("Saved");
  expect(control("Save")!.disabled).toBe(false);
});

function page(id: string) {
  return document.querySelector<HTMLElement>(`[data-settings-page="${id}"]`)!;
}
function sections(id: string) {
  return [...page(id).querySelectorAll("[data-profile-section]")].map((node) =>
    node.getAttribute("data-profile-section"),
  );
}
function titles(id: string) {
  return [...page(id).querySelectorAll("h2")].map((node) => node.textContent);
}

it("offers four tabs: Personal, Work, Access and Advanced", async () => {
  await render();
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  expect(tabs.map((node) => node.textContent)).toEqual(["Personal", "Work", "Access", "Advanced"]);
  expect(document.querySelectorAll("[data-settings-page]")).toHaveLength(4);
  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute("aria-controls")!);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
  }
  await press("Work");
  expect(page("personal").hidden).toBe(true);
  expect(page("work").hidden).toBe(false);
});

it("groups every setting under the tab that answers its question", async () => {
  await render();
  expect(titles("personal")).toEqual(["Identity", "Conversation"]);
  expect(sections("personal")).toEqual(["language", "personality", "persona", "behavior"]);
  expect(titles("work")).toEqual(["Work limits", "Presence and hours", "Notifications"]);
  expect(sections("work")).toEqual(["budget", "presence", "notifications"]);
  expect(titles("access")).toEqual([
    "Access presets",
    "Permission",
    "Job permissions",
    "Folders and commands",
    "Computer use",
    "Manual session supervision",
  ]);
  expect(titles("advanced")).toEqual(["Retention and usage", "Cost and context"]);
  // Collapsed disclosures keep their sections mounted, so drafts survive.
  expect(page("access").textContent).toContain("Customize access");
  expect(page("advanced").textContent).toContain("Ready for 24/7");
  expect(page("personal").textContent).toContain("Conversation");
});

it("shows the permission picker only once a worker execution exists", async () => {
  await render();
  expect(sections("access")).toEqual(["jobs"]);
  expect(page("access").textContent).toContain(
    "Choose a worker model before enabling job execution.",
  );
});

it("links to Models roles without a pool editor or writable pool request", async () => {
  const { onClose } = await render();
  await press("Work");
  await press("Manage models");
  expect(onClose).toHaveBeenCalledOnce();
  expect(openModelsSettings).toHaveBeenCalledWith("roles");
  expect(mock.request.mock.calls.some(([input]) => input.op === "models.pool.set")).toBe(false);
  expect(control("Add model")).toBeUndefined();
});

it("keeps a profile draft when the owner cancels navigation to Models", async () => {
  const { onClose } = await render();
  await press("Rename assistant");
  await press("Work");
  await press("Manage models");
  expect(openModelsSettings).not.toHaveBeenCalled();
  await press("Keep editing");
  expect(onClose).not.toHaveBeenCalled();
  expect(control("Save")!.disabled).toBe(false);
});

it("keeps preset grants selected while customizing and preserves the mounted owners", async () => {
  mock.full = true;
  mock.grant = { revision: 4, active: true, permissionLevel: "everything", criticalExclusions: [] };
  await render();
  await press("Access");
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Full access");
  expect(accessDetails().open).toBe(false);
  expect(sections("access")).toEqual(["jobs", "permissions"]);
  await setAccessDetails(true);
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Full access");
  expect(accessDetails().open).toBe(true);
  expect(control("Save")!.disabled).toBe(true);
  await press("Add folder");
  await setAccessDetails(false);
  await press("Save");
  expect(page("access").textContent).toContain("Folder rejected");
  expect(accessDetails().open).toBe(true);
  expect(mock.calls).toEqual(["folders"]);
});

it("reveals the hidden tab and nested details before focusing an invalid field", async () => {
  await render();
  const advanced = document.createElement("section");
  advanced.innerHTML =
    '<details><summary>Additional limits</summary><input type="number" min="1" value="0" required></details>';
  page("advanced").append(advanced);
  const details = advanced.querySelector("details")!;
  const input = advanced.querySelector("input")!;
  const focus = vi.spyOn(input, "focus");
  const report = vi.spyOn(input, "reportValidity").mockReturnValue(false);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  const invalid = new Event("invalid", { cancelable: true });
  await act(async () => {
    input.dispatchEvent(invalid);
  });
  expect(invalid.defaultPrevented).toBe(true);
  expect(page("advanced").hidden).toBe(false);
  expect(details.open).toBe(true);
  expect(frames).toHaveLength(1);
  await act(async () => {
    frames[0](0);
  });
  expect(focus).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledOnce();
});

const executionDraft = {
  harness: "codex",
  model: "gpt-6",
  runtimeMode: "supervised",
  modelSettings: {},
  maxRunMinutes: 60,
} as const;
/** A profile that already has a worker model, so the presets are selectable. */
function withExecution() {
  const base = snapshot;
  return () => {
    const value = base();
    value.profile.execution = executionDraft;
    return value;
  };
}

it("Full access grants everything with no exclusions only when the owner picks it and saves", async () => {
  mock.grant = { revision: 7, active: true, permissionLevel: "ask", criticalExclusions: [] };
  await render(withExecution());
  await press("Access");
  // Rendering alone never grants or writes anything.
  expect(mock.consentSets).toEqual([]);
  expect(accessPresets().getAttribute("aria-label")).not.toBe("Access presets: Full access");
  await chooseAccessPreset("Full access");
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Full access");
  expect(control("Save")!.disabled).toBe(false);
  expect(mock.consentSets).toEqual([]);
  await press("Save");
  expect(mock.consentSets).toEqual([
    {
      environmentId: "settings-fixture",
      expectedRevision: 7,
      permissionLevel: "everything",
      projectIds: [],
      criticalExclusions: [],
    },
  ]);
  expect(page("access").textContent).not.toContain("On this computer");
});

it("Work and ask replaces a broad native grant with ask", async () => {
  mock.full = true;
  mock.grant = { revision: 4, active: true, permissionLevel: "everything", criticalExclusions: [] };
  await render();
  await press("Access");
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Full access");
  await chooseAccessPreset("Work and ask");
  await press("Save");
  expect(mock.consentSets).toMatchObject([
    {
      expectedRevision: 4,
      permissionLevel: "ask",
      projectIds: [],
      criticalExclusions: [
        "pushMain",
        "deleteProject",
        "deleteSession",
        "sendMessages",
        "computerUse",
        "spend",
      ],
    },
  ]);
  expect(page("access").textContent).not.toContain("On this computer");
});

it("Full autonomy grants everything without spend only on Save, and Work and ask restores spend", async () => {
  mock.grant = { revision: 9, active: true, permissionLevel: "ask", criticalExclusions: [] };
  await render(withExecution());
  await press("Access");
  await chooseAccessPreset("Full autonomy");
  await press("Save");
  expect(mock.consentSets).toEqual([
    {
      environmentId: "settings-fixture",
      expectedRevision: 9,
      permissionLevel: "everything",
      projectIds: [],
      criticalExclusions: [
        "pushMain",
        "deleteProject",
        "deleteSession",
        "sendMessages",
        "computerUse",
      ],
    },
  ]);
  await chooseAccessPreset("Work and ask");
  await press("Save");
  expect(mock.consentSets[1]).toMatchObject({
    permissionLevel: "ask",
    criticalExclusions: [
      "pushMain",
      "deleteProject",
      "deleteSession",
      "sendMessages",
      "computerUse",
      "spend",
    ],
  });
});

it("a Host mirror of everything never shows Full access without an active native grant", async () => {
  mock.full = true;
  for (const grant of [
    null,
    { revision: 2, active: false, permissionLevel: "everything", criticalExclusions: [] },
  ]) {
    mock.grant = grant;
    await render();
    await press("Access");
    expect(accessPresets().getAttribute("aria-label")).not.toBe("Access presets: Full access");
    expect(page("access").textContent).toContain(
      grant
        ? "belongs to other Host credentials"
        : "No standing permission is saved on this device",
    );
    // An unrelated Save never renews or elevates the native grant.
    await press("Rename assistant");
    await press("Save");
    expect(mock.consentSets).toEqual([]);
    await act(async () => root!.unmount());
    root = undefined;
    container.remove();
  }
});

it("blocks presets and says so when the native grant cannot be read", async () => {
  mock.readFails = true;
  await render(withExecution());
  await press("Access");
  expect(page("access").textContent).toContain(
    "The permission saved on this device could not be read. Reopen settings.",
  );
  expect(accessPresets().disabled).toBe(true);
});

it("keeps owner-selected critical exclusions when Full access is chosen first", async () => {
  mock.grant = null;
  await render(withExecution());
  await press("Access");
  await chooseAccessPreset("Full access");
  await setAccessDetails(true);
  const spend = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
    (input) => input.closest("label")?.textContent === "Spend money",
  )!;
  await act(async () => spend.click());
  expect(accessPresets().getAttribute("aria-label")).not.toBe("Access presets: Full access");
  await press("Save");
  expect(mock.consentSets).toMatchObject([
    { permissionLevel: "everything", criticalExclusions: ["spend"] },
  ]);
});
