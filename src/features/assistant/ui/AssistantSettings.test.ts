// @vitest-environment happy-dom
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
vi.mock("../../settings/public/modelsSettingsLink", () => ({ openModelsSettings: vi.fn() }));
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadVoiceSettings, saveVoiceSettings } from "../../voice/model/voiceSettings";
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
  failFolders: true,
  computer: { full: false, physical: true },
  folders: { commands: false, changes: false },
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
      const [physical, setPhysical] = useState(true);
      const [dirty, setDirty] = useState(false);
      useEffect(() => {
        mock.computer = { full, physical };
        onDraftStateChange?.({
          dirty,
          pending: false,
          access: {
            enabled: true,
            permissionMode: full ? "full" : "ask",
            allowPhysicalInput: physical,
          },
        });
      }, [dirty, full, physical, onDraftStateChange]);
      useEffect(() => {
        accessRef.current = (choice: string, preset?: boolean, allowPhysicalInput?: boolean) => {
          setFull(choice === "full");
          if (allowPhysicalInput !== undefined) setPhysical(allowPhysicalInput);
          else if (preset || choice === "full") setPhysical(true);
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

// Its own suite covers the connections; here they would only reach for a Host.
vi.mock("./settings/connections/AssistantConnectionsSettings", () => ({
  AssistantConnectionsSettings: () => null,
}));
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
      const [commands, setCommands] = useState(mock.full);
      const [changes, setChanges] = useState(mock.full);
      const [dirty, setDirty] = useState(false);
      const [error, setError] = useState("");
      useEffect(() => {
        mock.folders = { commands, changes };
        onDraftStateChange?.({
          dirty,
          pending: false,
          runWithoutAsking: commands,
          allowChangesWithoutAsking: changes,
        });
      }, [dirty, commands, changes, onDraftStateChange]);
      useEffect(() => {
        accessRef.current = (value: boolean, allowChanges = value) => {
          setCommands(value);
          setChanges(allowChanges);
          setDirty(true);
        };
        saveRef.current = async () => {
          mock.calls.push("folders");
          if (!mock.failFolders) {
            setDirty(false);
            return;
          }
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
  mock.failFolders = true;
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

it("opens Access first and keeps personal and work settings together", async () => {
  await render();
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  expect(tabs.map((node) => node.textContent)).toEqual(["Access", "Personal", "Work"]);
  expect(document.querySelectorAll("[data-settings-page]")).toHaveLength(3);
  expect(page("access").hidden).toBe(false);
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
  expect(sections("personal")).not.toContain("behavior");
  expect(page("personal").textContent).not.toContain("Voice assistant");
  await act(async () => saveVoiceSettings({ ...loadVoiceSettings(), enabled: true }));
  expect(page("personal").textContent).toContain("Voice assistant");
  expect(sections("personal")).toEqual(["language", "personality", "persona", "behavior"]);
  expect(titles("work")).toEqual([
    "Work limits",
    "Presence and hours",
    "Notifications",
    "Retention and usage",
    "Cost and context",
  ]);
  expect(sections("work")).toEqual(["budget", "presence", "notifications", "cost"]);
  expect(titles("access")).toEqual([
    "Access presets",
    "Permission",
    "Job permissions",
    "Folders and commands",
    "Computer use",
    "Manual session supervision",
  ]);
  // Collapsed disclosures keep their sections mounted, so drafts survive.
  expect(page("access").textContent).toContain("Customize access");
  expect(page("work").textContent).toContain("Ready for 24/7");
  expect(page("personal").textContent).toContain("Conversation");
});

it("shows the permission picker only once a worker execution exists", async () => {
  await render();
  expect(sections("access")).toEqual(["jobs"]);
  expect(page("access").textContent).toContain(
    "Choose a worker model before enabling job execution.",
  );
});

it("opens shared Computer use settings only after resolving the assistant draft", async () => {
  const { onClose } = await render();
  const destinations: unknown[] = [];
  const opened = (event: Event) => destinations.push((event as CustomEvent).detail);
  window.addEventListener("bycoda:open-settings", opened);
  try {
    await press("Change project scope");
    expect(footerText()).toContain("1 unsaved change");
    const open = [...page("access").querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Open settings",
    )!;
    expect(open.disabled).toBe(false);
    await act(async () => open.click());
    await press("Keep editing");
    expect(destinations).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => open.click());
    await press("Discard and leave");
    expect(onClose).toHaveBeenCalledOnce();
    expect(destinations).toEqual(["computerUse"]);
  } finally {
    window.removeEventListener("bycoda:open-settings", opened);
  }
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
  page("work").append(advanced);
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
  expect(page("work").hidden).toBe(false);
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

it("offers one Full access choice and Work and ask as its reversible fallback", async () => {
  mock.grant = { revision: 9, active: true, permissionLevel: "ask", criticalExclusions: [] };
  await render(withExecution());
  await press("Access");
  await act(async () => accessPresets().click());
  expect(control("Work and ask")).toBeDefined();
  expect(control("Full access")).toBeDefined();
  expect(control("Full autonomy")).toBeUndefined();
  await press("Full access");
  await chooseAccessPreset("Work and ask");
  await chooseAccessPreset("Full access");
  expect(mock.consentSets).toEqual([]);
  mock.failFolders = false;
  await press("Save");
  expect(mock.consentSets).toEqual([
    {
      environmentId: "settings-fixture",
      expectedRevision: 9,
      permissionLevel: "everything",
      projectIds: [],
      criticalExclusions: [],
    },
  ]);
  expect(mock.computer).toEqual({ full: true, physical: true });
  expect(mock.folders).toEqual({ commands: true, changes: true });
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
  expect(mock.computer).toEqual({ full: false, physical: true });
  expect(mock.folders).toEqual({ commands: false, changes: false });
});

it("does not present a stale native grant as full when the Host has narrower access", async () => {
  mock.full = true;
  mock.grant = { revision: 4, active: true, permissionLevel: "everything", criticalExclusions: [] };
  await render(() => {
    const current = snapshot();
    Object.assign(current.profile, { criticalExclusions: ["sendMessages"] });
    return current;
  });
  expect(accessPresets().getAttribute("aria-label")).not.toBe("Access presets: Full access");
  await setAccessDetails(true);
  expect(exception("Send messages").checked).toBe(false);
  expect(control("Renew on Save")).toBeDefined();
  expect(mock.consentSets).toEqual([]);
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

function exception(label: string) {
  const found = [
    ...page("access").querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ].filter((input) => input.closest("label")?.textContent === label);
  // One control per exception, even with Customize access open.
  expect(found, label).toHaveLength(1);
  return found[0];
}

it("grants and withdraws all nine permissions together without changing the worker", async () => {
  mock.full = true;
  mock.failFolders = false;
  mock.grant = { revision: 4, active: true, permissionLevel: "everything", criticalExclusions: [] };
  await render();
  await press("Access");
  const all = () => exception("Allow all without asking");
  expect(all().checked).toBe(true);
  await act(async () => all().click());
  expect(mock.computer).toEqual({ full: false, physical: false });
  expect(mock.folders).toEqual({ commands: false, changes: false });
  expect(mock.consentSets).toEqual([]);
  await press("Save");
  expect(mock.consentSets[0].criticalExclusions).toEqual([
    "pushMain",
    "deleteProject",
    "deleteSession",
    "sendMessages",
    "computerUse",
    "spend",
  ]);
  await act(async () => exception("Send messages").click());
  expect(all().indeterminate).toBe(true);
  await act(async () => all().click());
  expect(mock.computer).toEqual({ full: true, physical: true });
  expect(mock.folders).toEqual({ commands: true, changes: true });
  await press("Save");
  expect(mock.consentSets[1]).toMatchObject({
    permissionLevel: "everything",
    criticalExclusions: [],
  });
});

it("checks permitted actions and saves only the unchecked exceptions", async () => {
  mock.grant = null;
  await render(withExecution());
  await press("Access");
  // Exceptions belong to Full access only.
  expect(page("access").textContent).not.toContain("Allow all without asking");
  await chooseAccessPreset("Full access");
  await setAccessDetails(true);
  const labels = [
    "Push to main",
    "Delete projects",
    "Delete conversations",
    "Send messages",
    "Computer use",
    "Spend money",
    "Physical input",
    "Commands",
    "File changes",
  ];
  for (const label of labels) expect(exception(label).checked, label).toBe(true);
  for (const label of ["Spend money", "Physical input", "Commands"])
    await act(async () => exception(label).click());
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Full access");
  expect(exception("Spend money").checked).toBe(false);
  expect(exception("Physical input").checked).toBe(false);
  expect(exception("Commands").checked).toBe(false);
  expect(exception("File changes").checked).toBe(true);
  // Re-enabling Computer use never turns physical input back on.
  await act(async () => exception("Computer use").click());
  expect(mock.computer).toEqual({ full: false, physical: false });
  await act(async () => exception("Computer use").click());
  expect(mock.computer).toEqual({ full: true, physical: false });
  mock.failFolders = false;
  await press("Save");
  expect(mock.consentSets).toMatchObject([
    { permissionLevel: "everything", projectIds: [], criticalExclusions: ["spend"] },
  ]);
  expect(mock.folders).toEqual({ commands: false, changes: true });
  expect(mock.calls).toEqual(["profile", "computer", "folders"]);
});

it("leaves a scoped custom grant readable and unchanged when other settings are saved", async () => {
  mock.grant = {
    revision: 5,
    active: true,
    permissionLevel: "projects",
    projectIds: ["p1"],
    criticalExclusions: ["spend"],
  };
  await render(() => {
    const value = withExecution()();
    Object.assign(value.profile, {
      permissionLevel: "projects",
      permissionProjectIds: ["p1"],
      criticalExclusions: ["spend"],
    });
    return value;
  });
  await press("Access");
  expect(accessPresets().getAttribute("aria-label")).toBe("Access presets: Custom");
  expect(accessDetails().querySelector("summary")?.textContent).toBe("Customize access");
  await setAccessDetails(true);
  expect(exception("Spend money").checked).toBe(false);
  await press("Rename assistant");
  await press("Save");
  expect(mock.consentSets).toEqual([]);
  const update = mock.request.mock.calls.find(([input]) => input.op === "profile.update")![0];
  // Re-sending grant or schedule fields aborts the Host's running turns.
  expect(update.patch).toEqual({ name: "Ada" });
});
