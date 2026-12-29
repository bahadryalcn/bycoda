// @vitest-environment happy-dom
import { act, createElement, useState, type ComponentProps, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../../shared/i18n";
import { ModelOrderSettings } from "./ModelOrderSettings";
import { ModelOrderLimits } from "./ModelOrderLimits";
import { orderDraft, prepareOrderSave, type OrderDraft } from "../../model/modelRoutingDraft";
import { EMPTY_MODEL_ROUTING } from "../../../../shared/model/host-contracts/model-routing";
import { ModelOrderRow } from "./ModelOrderRow";
import { clearRetainedTransactions } from "../../model/retainedTransaction";
import { useOrderDraft, useOrderSettings } from "./useOrderDraft";
import { pendingSources } from "../../../../shared/ui/settings/pendingChanges";
import type { ModelPicker } from "../../../sessions/public/ModelPicker";

let picker: ComponentProps<typeof ModelPicker>;
let failover = "off";
vi.mock("../../../sessions/public/ModelPicker", () => ({
  ModelPicker: (props: ComponentProps<typeof ModelPicker>) => {
    picker = props;
    return createElement("span", null, "Model picker");
  },
}));
vi.mock("../../../sessions/public/models", () => ({
  defaultModelSettings: () => ({
    effort: "high",
    crossAdvisor: "reserved",
    imageModels: "reserved",
  }),
  resolveModel: () => ({}),
  modelEffortSetting: () => ({
    id: "effort",
    options: [{ value: "low" }, { value: "high" }],
  }),
  isPickerProviderVisible: (id: string) => id !== "opencode",
  subscribePickerVisibility: () => () => undefined,
  getPickerVisibilitySnapshot: () => 0,
}));
vi.mock("../../../providers/public/accountIdentity", () => ({ AccountColorDot: () => null }));
vi.mock("../../../settings/public/settings", () => ({
  loadUsageLimitFailover: () => failover,
}));
vi.mock("../../../automations/public/hostMachines", () => ({
  machineCapabilities: async () => [],
}));
// A Host source that reports no providers: the list derives its Add choices from it.
const source = vi.hoisted(() => ({ id: "host" as string | undefined }));
vi.mock("../../../sessions/public/modelSource", () => ({
  useModelSource: () => ({
    id: source.id,
    available: () => false,
    probed: () => true,
    modelsFor: () => [],
    resolve: (_harness: string, model: string) => ({ name: model }),
  }),
}));
vi.mock("../../../sessions/public/ModelLabel", () => ({ ModelLabel: () => null }));
vi.mock("../../model/modelProfile", () => ({
  modelProfile: () => ({ intelligence: 4, cost: 2, estimated: true }),
}));
vi.mock("./useOrderDraft", () => ({ useOrderSettings: vi.fn(), useOrderDraft: vi.fn() }));
vi.mock("../../model/modelRoutingClient", () => ({
  useModelRoutingStatus: () => ({
    entries: [],
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
  resolveModelRouting: async () => ({ ok: false, reason: "notConfigured", skipped: [] }),
}));
vi.mock("../../../../shared/ui/settings", async () => {
  const { SettingsSaveBar } = await import("../../../../shared/ui/settings/SettingsSaveBar");
  return {
    SettingsSaveBar,
    SettingResetButton: ({ onReset }: { onReset: () => void }) =>
      createElement("button", {
        type: "button",
        "aria-label": "Restore default",
        onClick: onReset,
      }),
    SettingsFeedback: ({ children }: { children: ReactNode }) => createElement("p", null, children),
    Group: ({
      title,
      description,
      action,
      children,
    }: {
      title?: ReactNode;
      description?: string;
      action?: ReactNode;
      children: ReactNode;
    }) =>
      createElement(
        "section",
        null,
        title ? createElement("h3", null, title) : null,
        description ? createElement("p", null, description) : null,
        action,
        children,
      ),
    Row: ({
      label,
      description,
      scope,
      info,
      children,
    }: {
      label: ReactNode;
      description?: string;
      scope?: string;
      info?: ReactNode;
      children: ReactNode;
    }) =>
      createElement(
        "div",
        null,
        label,
        info ? createElement("span", { "data-row-info": true }, info) : null,
        description ? createElement("p", null, description) : null,
        scope ? createElement("span", { "data-row-scope": true }, scope) : null,
        children,
      ),
  };
});
vi.mock("../../../providers/public/providerAccounts", async (importOriginal) => ({
  accountDisplayLabel: (
    await importOriginal<typeof import("../../../providers/public/providerAccounts")>()
  ).accountDisplayLabel,
  subscribeProviderAccounts: () => () => {},
  providerAccountsStorageRevision: () => "1",
  isSharedCliAccountProvider: (harness: string) =>
    harness === "opencode" || harness === "antigravity",
  isProviderAccountKind: (value: unknown) =>
    value === "personal" || value === "work" || value === "shared",
  sharedCliAccount: (provider: "opencode" | "antigravity") => ({
    id: "default",
    provider,
    label: "",
    kind: "personal",
  }),
  providerAccounts: () => [
    { id: "default", label: "Default account" },
    { id: "work", label: "Work login", kind: "work" },
    { id: "own", label: "Own login", kind: "personal" },
  ],
  defaultProviderAccountId: () => "default",
  PROVIDER_ACCOUNT_PROVIDERS: ["claude", "codex", "grok"],
  supportsProviderAccounts: (harness: string) => ["claude", "codex", "grok"].includes(harness),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  clearRetainedTransactions();
  failover = "off";
  editorError = "";
  editorInvalidId = undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});

it.each([
  { dailyAgentMinutes: 120, usedMinutes: 75, limitReached: false },
  { dailyAgentMinutes: 120, usedMinutes: 125, limitReached: true },
  { dailyAgentMinutes: 0, usedMinutes: 75, limitReached: false },
])("shows acknowledged machine usage independently of draft limits: %j", async (usage) => {
  const limits = { machineId: "host", machineName: "Workstation", maxRunningTasks: 2, ...usage };
  const draft = orderDraft(
    { ...EMPTY_MODEL_ROUTING, version: 0, updatedAt: 0 },
    { maxRunningTasks: 2, dailyAgentMinutes: 999 },
  );
  await act(() =>
    root.render(createElement(ModelOrderLimits, { draft, usage: limits, onChange: vi.fn() })),
  );
  expect(container.textContent).toContain("Used today");
  expect(container.textContent).toContain(usage.usedMinutes === 125 ? "2h 5m" : "1h 15m");
  expect(!!container.querySelector('[aria-label="Limit reached"]')).toBe(usage.limitReached);
  const meter = container.querySelector('[role="meter"]');
  if (usage.dailyAgentMinutes > 0) {
    expect(meter?.getAttribute("aria-valuemax")).toBe("120");
    expect(meter?.getAttribute("aria-valuenow")).toBe(String(Math.min(120, usage.usedMinutes)));
  } else expect(meter).toBeNull();
  expect(container.textContent?.includes(" of 2h 0m")).toBe(usage.dailyAgentMinutes > 0);
});

it("uses the locale's complete agent-time fraction when usage is stale", async () => {
  const previousLocale = getLanguagePreference();
  try {
    await setLanguagePreference("tr");
    const draft = orderDraft(
      { ...EMPTY_MODEL_ROUTING, version: 0, updatedAt: 0 },
      { dailyAgentMinutes: 120, maxRunningTasks: 2 },
    );
    const usage = {
      machineId: "host",
      machineName: "Workstation",
      maxRunningTasks: 2,
      dailyAgentMinutes: 120,
      usedMinutes: 75,
      limitReached: false,
      stale: true,
    };
    await act(() =>
      root.render(createElement(ModelOrderLimits, { draft, usage, onChange: vi.fn() })),
    );
    const value = container.querySelector('[role="meter"]')?.getAttribute("aria-valuetext");
    expect(value).toMatch(/: .+ \/ .+/);
  } finally {
    await act(() => setLanguagePreference(previousLocale));
  }
});

it("shows one cap scope at a time and keeps saved provider caps available", async () => {
  const limits = {
    machineId: "host",
    machineName: "Workstation",
    maxRunningTasks: 2,
    dailyAgentMinutes: 0,
    usedMinutes: 0,
    limitReached: false,
  };
  const draft = orderDraft(
    {
      ...EMPTY_MODEL_ROUTING,
      version: 0,
      updatedAt: 0,
      workCaps: { providers: { codex: { daily: { tokens: 500 } } } },
    } as never,
    { maxRunningTasks: 2, dailyAgentMinutes: 0 },
  );
  await act(() =>
    root.render(createElement(ModelOrderLimits, { draft, usage: limits, onChange: vi.fn() })),
  );
  expect(container.textContent).toContain("All providers");
  const tokenInputs = () =>
    [...container.querySelectorAll<HTMLInputElement>("input")].filter(
      (input) => input.getAttribute("role") === "combobox",
    );
  // Only the chosen scope's fields are shown; the saved Codex cap stays one pick away.
  expect(tokenInputs().map((input) => input.value)).toEqual(["", "", ""]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Provider:"]')?.click(),
  );
  const codex = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent === "Codex",
  );
  await act(async () => codex?.click());
  expect(tokenInputs().map((input) => input.value)).toContain("500");
  expect(container.textContent).not.toContain("Daily cost");
});

it("scopes the global Cost limits switch, warns before clearing populated caps, and preserves tokens, reserves and draft reset", async () => {
  const limits = {
    machineId: "host",
    machineName: "Workstation",
    maxRunningTasks: 2,
    dailyAgentMinutes: 0,
    usedMinutes: 0,
    limitReached: false,
  };
  const baseDraft = orderDraft(
    {
      ...EMPTY_MODEL_ROUTING,
      version: 0,
      updatedAt: 0,
      workCaps: {
        total: { daily: { tokens: 1000, costUsd: 50 } },
        providers: {
          claude: { daily: { tokens: 400, costUsd: 20 } },
          codex: { weekly: { costUsd: 35 } },
        },
        reservePercent: { claude: 15 },
      },
    } as never,
    { maxRunningTasks: 2, dailyAgentMinutes: 0 },
  );
  let current = baseDraft;
  const render = () =>
    act(async () =>
      root.render(
        createElement(ModelOrderLimits, {
          draft: current,
          usage: limits,
          onChange: (next) => {
            current = next;
          },
        }),
      ),
    );
  await render();

  // Select Claude in the scoped provider selector.
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Provider:"]')?.click(),
  );
  const claude = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent === "Claude Code",
  );
  await act(async () => claude?.click());

  // Accessible scope on the global Cost limits switch is visible even when Claude is selected.
  expect(container.textContent).toContain("Applies to all providers and total caps.");
  const costSwitch = container.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Cost limits (all providers)"]',
  )!;
  expect(costSwitch).not.toBeNull();
  expect(costSwitch.getAttribute("aria-checked")).toBe("true");

  // Keep free (%) exposes an explanation of automatic selection, tightest plan window, and overrides.
  expect(container.textContent).toContain("tightest applicable plan window");
  expect(container.textContent).toContain("Separate from calendar token and cost limits.");

  // Turning off Cost limits warns before clearing; cancelling preserves all populated USD caps.
  await act(async () => costSwitch.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.textContent).toContain("Clear all cost limits?");
  expect(dialog.textContent).toContain("All providers");
  expect(dialog.textContent).toContain("Claude Code");
  expect(dialog.textContent).toContain("Codex");
  expect(dialog.textContent).toContain("Save changes");
  const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Cancel",
  )!;
  await act(async () => cancel.click());
  expect(current.workCaps.total.daily.costUsd).toBe("50");
  expect(current.workCaps.providers.claude?.daily.costUsd).toBe("20");
  expect(current.workCaps.providers.codex?.weekly.costUsd).toBe("35");

  // Confirming clears USD caps across total, Claude and Codex while keeping tokens and reserves.
  await act(async () => costSwitch.click());
  const confirmClear = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((button) => button.textContent?.trim() === "Clear cost limits")!;
  await act(async () => confirmClear.click());
  await render();
  expect(current.workCaps.total.daily.costUsd).toBe("");
  expect(current.workCaps.providers.claude?.daily.costUsd).toBe("");
  expect(current.workCaps.providers.codex?.weekly.costUsd).toBe("");
  expect(current.workCaps.total.daily.tokens).toBe("1000");
  expect(current.workCaps.providers.claude?.daily.tokens).toBe("400");
  expect(current.workCaps.reserve.claude).toBe("15");
  expect(costSwitch.getAttribute("aria-checked")).toBe("false");

  // Resetting the draft before save restores Cost limits on and shows the saved USD caps again.
  current = baseDraft;
  await render();
  expect(costSwitch.getAttribute("aria-checked")).toBe("true");
  expect(container.textContent).toContain("Daily cost (USD)");
});

function rowProps(): ComponentProps<typeof ModelOrderRow> {
  return {
    entry: {
      id: "a",
      harness: "claude",
      model: "sonnet",
      modelSettings: { effort: "medium" },
      unknownLimit: "use",
    },
    index: 0,
    count: 2,
    percent: "25",
    providerPercent: "",
    status: { entryId: "a", leftPercent: 15, skip: "belowLimit" },
    statusLoading: false,
    sortable: {
      setItemRef: vi.fn(),
      onItemPointerDown: vi.fn(),
      onItemKeyDown: vi.fn(),
      draggingId: null,
    } as unknown as ComponentProps<typeof ModelOrderRow>["sortable"],
    onChange: vi.fn(),
    onPercent: vi.fn(),
    onRemove: vi.fn(),
  };
}

it.each([
  { machineId: "host", supported: false },
  { machineId: undefined, supported: true },
])("shows unavailable state without querying when %j", async (props) => {
  await act(() => root.render(createElement(ModelOrderSettings, props)));
  expect(container.textContent).toContain("Automatic models are not available");
  expect(useOrderSettings).not.toHaveBeenCalled();
  expect(container.querySelector("input")).toBeNull();
});

it("renders one line with picker, profile, settings, quota and skip reason", async () => {
  await act(() => root.render(createElement(ModelOrderRow, rowProps())));
  expect(picker.presentation).toBe("field");
  expect(container.textContent).toContain("15% left");
  // The skip reason is visible text, not a tooltip behind an icon.
  expect(container.textContent).toContain("Below the reserved limit");
  expect(container.textContent).toContain("4/5 $$");
  // The picker names the account itself; the row has no account column of its own.
  expect(picker.hideAgentSettings).toBe(true);
  expect(container.textContent).not.toContain("Default account");
  // The settings sit in the row; nothing hides behind an overflow menu.
  expect(container.querySelector('[aria-haspopup="dialog"]')).toBeNull();
  expect(container.querySelector('input[type="number"]')).not.toBeNull();
});

it("shows one Provider off chip instead of the skip reason and Next for a provider turned off", async () => {
  const props = rowProps();
  props.entry.harness = "opencode";
  // An explicit Host source never reads this computer's provider switches.
  await act(() => root.render(createElement(ModelOrderRow, { ...props, next: true })));
  expect(container.textContent).not.toContain("Provider off");
  source.id = undefined;
  try {
    await act(() => root.render(createElement(ModelOrderRow, { ...props, next: false })));
    expect(container.textContent).toContain("Provider off");
    expect(container.textContent).not.toContain("Below the reserved limit");
    await act(() => root.render(createElement(ModelOrderRow, { ...props, next: true })));
    expect(container.textContent).not.toContain("Next");
  } finally {
    source.id = "host";
  }
});

it("passes the account to the picker and shows the row settings inline", async () => {
  const props = rowProps();
  props.entry.providerAccountId = "work";
  await act(() => root.render(createElement(ModelOrderRow, props)));
  expect(picker.accountId).toBe("work");
  expect(picker.accountChoices).toBe(true);
  const percent = container.querySelector<HTMLInputElement>('input[type="number"]')!;
  expect(percent.getAttribute("aria-label") ?? percent.labels?.[0]?.textContent).toContain(
    "Keep % for my own use",
  );
  expect(percent.value).toBe("25");
  // A switch, so the selection stays the row's only checkbox.
  const skip = container.querySelector<HTMLButtonElement>(
    '[role="switch"][aria-label="Skip if limit unknown"]',
  )!;
  expect(skip.getAttribute("aria-checked")).toBe("false");
  await act(() => skip.click());
  expect(props.onChange).toHaveBeenLastCalledWith(
    expect.objectContaining({ unknownLimit: "skip" }),
  );
});

it("strips delegation defaults on model selection, preserves picker account selection", async () => {
  const props = rowProps();
  await act(() => root.render(createElement(ModelOrderRow, props)));
  await act(() => picker.onChange("codex", "gpt", "work"));
  expect(props.onChange).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "codex",
      model: "gpt",
      providerAccountId: "work",
      modelSettings: { effort: "high" },
    }),
  );
  await act(() =>
    picker.onSettingsChange({
      effort: "low",
      crossSubagents: "reserved",
      crossSubagentMaxEffort: "reserved",
    }),
  );
  expect(props.onChange).toHaveBeenLastCalledWith(
    expect.objectContaining({ modelSettings: { effort: "low" } }),
  );
});

it("saves Grok accounts and clears the account for a provider without profiles", async () => {
  const props = rowProps();
  props.entry.providerAccountId = "work";
  await act(() => root.render(createElement(ModelOrderRow, props)));
  await act(() => picker.onChange("grok", "grok", "work"));
  expect(props.onChange).toHaveBeenCalledWith(
    expect.objectContaining({ harness: "grok", providerAccountId: "work" }),
  );
  await act(() => picker.onChange("opencode", "model", "work"));
  expect(props.onChange).toHaveBeenLastCalledWith(
    expect.objectContaining({ providerAccountId: undefined }),
  );
  await act(() =>
    root.render(
      createElement(ModelOrderRow, {
        ...props,
        entry: { ...props.entry, harness: "opencode", providerAccountId: undefined },
      }),
    ),
  );
  expect(container.textContent).not.toContain("Account");
});

it("reorders with the grip only and removes with the row button", async () => {
  const props = rowProps();
  await act(() => root.render(createElement(ModelOrderRow, props)));
  expect(container.querySelector('[aria-label="Move model 1 down"]')).toBeNull();
  expect(container.querySelector('[aria-label="Reorder model 1"]')).not.toBeNull();
  await act(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Remove model 1"]')!.click(),
  );
  expect(props.onRemove).toHaveBeenCalledOnce();
});

it("distinguishes a genuine unknown quota from loading", async () => {
  const props = rowProps();
  props.status = { entryId: "a" };
  props.statusLoading = false;
  await act(() => root.render(createElement(ModelOrderRow, props)));
  expect(container.textContent).toContain("Limit unknown");
  expect(container.textContent).not.toContain("could not be read");
  props.statusLoading = true;
  await act(() => root.render(createElement(ModelOrderRow, props)));
  expect(container.textContent).toContain("Reading limit");
});

it("shows unavailable rather than unknown when the quota read fails", async () => {
  const props = rowProps();
  props.status = undefined;
  props.statusLoading = false;
  props.statusError = true;
  await act(() => root.render(createElement(ModelOrderRow, props)));
  expect(container.textContent).toContain("Limit unavailable");
  expect(container.textContent).not.toContain("Limit unknown");
});

// The whole Background work screen edits one draft and saves it once.
const NO_LIMITS = { maxRunningTasks: 2, dailyAgentMinutes: 0 };
const modelEntry = (id: string, harness: string, providerAccountId?: string) => ({
  id,
  harness,
  model: "m",
  modelSettings: {},
  unknownLimit: "use" as const,
  ...(providerAccountId ? { providerAccountId } : {}),
});
const saves: ReturnType<typeof prepareOrderSave>[] = [];
let editorDirty = false;
let editorError = "";
let editorInvalidId: string | undefined;
const tabButton = (name: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
    tab.textContent?.startsWith(name),
  )!;
const openTab = (name: string) => act(async () => tabButton(name).click());

async function renderScreen(
  entries: ReturnType<typeof modelEntry>[],
  pools: object[] = [],
  waitForSave?: Promise<void>,
) {
  const routing = {
    ...EMPTY_MODEL_ROUTING,
    version: 3,
    updatedAt: 0,
    entries,
    pools,
  } as never;
  const initial = orderDraft(routing, NO_LIMITS);
  vi.mocked(useOrderSettings).mockReturnValue({
    routing: { loading: false, state: routing },
    catalog: { data: undefined },
    limits: { isPending: false, data: { state: NO_LIMITS }, refetch: vi.fn() },
  } as never);
  vi.mocked(useOrderDraft).mockImplementation((() => {
    const [draft, setDraft] = useState<OrderDraft>(initial);
    editorDirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const change = (next: OrderDraft) => setDraft(next);
    return {
      draft,
      base: initial,
      dirty: editorDirty,
      pending: false,
      saved: false,
      validation: "",
      error: editorError,
      invalidEntryId: editorInvalidId,
      conflict: false,
      change,
      edit: (operation: (current: OrderDraft) => OrderDraft) => change(operation(draft)),
      save: async () => {
        await waitForSave;
        saves.push(prepareOrderSave(draft));
      },
      revert: vi.fn(),
      reload: vi.fn(),
    };
  }) as never);
  const client = new QueryClient();
  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ModelOrderSettings, { machineId: "host", supported: true }),
      ),
    ),
  );
}
const headings = () => [...container.querySelectorAll("h3")].map((item) => item.textContent);

it("returns the Host save promise to the shared leave guard", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await renderScreen([modelEntry("save", "codex")], [], wait);
  await openTab("Limits");
  const input = container.querySelector<HTMLInputElement>('[aria-label="Max concurrent tasks"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "3");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const saving = pendingSources()
    .find((source) => source.id.startsWith("background-work:"))!
    .save();
  expect(saving).toBeInstanceOf(Promise);
  finish();
  await saving;
});

it("starts an empty catalog with setup instead of the role assignment form", async () => {
  await renderScreen([]);
  expect(container.textContent).toContain("No models configured");
  expect(container.textContent).toContain("Set up with rules");
  expect(container.textContent).toContain("Set up with AI");
  expect(tabButton("Models & order").getAttribute("aria-selected")).toBe("true");
});

it("offers four tabs and opens on Jobs with no unsaved changes", async () => {
  await renderScreen([modelEntry("s1", "grok")]);
  const tabs = [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
  // Helpers (subagents, advisor) live in Defaults only, so there is no Agents tab.
  expect(tabs).toEqual(["Jobs", "Models & order", "Groups", "Limits"]);
  expect(tabButton("Jobs").getAttribute("aria-selected")).toBe("true");
  expect(container.textContent).toContain("Task worker");
  expect(container.querySelector("[data-settings-save-bar]")).toBeNull();
});

it("offers setup beside every tab, quiet when configured and primary when empty", async () => {
  await renderScreen([modelEntry("s1", "grok")]);
  const rulesBtn = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Set up with rules",
    )!;
  expect(rulesBtn().getAttribute("data-button-variant")).toBe("outline");
  expect(container.querySelector('[role="img"][aria-label="Help"]')).not.toBeNull();
  await openTab("Groups");
  expect(container.textContent).toContain("Set up with rules");
  await act(() => root.unmount());
  root = createRoot(container);
  await renderScreen([]);
  expect(rulesBtn().getAttribute("data-button-variant")).toBe("primary");
});

it("marks the tab with unsaved changes and keeps one Save for all of them", async () => {
  await renderScreen([modelEntry("s1", "grok")]);
  await openTab("Models & order");
  await act(() => picker.onChange("codex", "gpt-new"));
  expect(container.querySelectorAll("[data-settings-save-bar]")).toHaveLength(1);
  const dot = (name: string) => tabButton(name).querySelector('[aria-label="Unsaved changes"]');
  expect(dot("Models & order")).not.toBeNull();
  expect(dot("Jobs")).toBeNull();
  expect(dot("Limits")).toBeNull();
});

it("names every job that follows the order and the chat fallback only when it is on", async () => {
  await renderScreen([modelEntry("s1", "grok")]);
  await openTab("Models & order");
  expect(container.textContent).toMatch(/Used by: Task worker, Task reviewer, /);
  expect(container.textContent).not.toContain("Chat fallback");
  await act(() => root.unmount());
  root = createRoot(container);
  failover = "order";
  await renderScreen([modelEntry("s1", "grok")]);
  await openTab("Models & order");
  expect(container.textContent).toMatch(/Used by: Task worker, .*, Chat fallback/);
});

it("shows the refused row from the save bar and highlights it", async () => {
  editorError = 'Model m is unavailable on this Host (entry id: "s2").';
  editorInvalidId = "s2";
  await renderScreen([modelEntry("s1", "grok"), modelEntry("s2", "claude")]);
  expect(tabButton("Jobs").getAttribute("aria-selected")).toBe("true");
  const show = [...container.querySelectorAll("button, a")].find(
    (item) => item.textContent === "Show",
  ) as HTMLElement;
  expect(show).toBeTruthy();
  await act(async () => show.click());
  expect(tabButton("Models & order").getAttribute("aria-selected")).toBe("true");
  const row = container.querySelector<HTMLElement>('[data-entry-id="s2"]')!;
  expect(row.getAttribute("data-surface-tone")).toBe("warning");
  expect(row.textContent).toContain("is unavailable on this Host");
  expect(container.querySelector('[data-entry-id="s1"]')?.getAttribute("data-surface-tone")).toBe(
    null,
  );
});

async function showAccountView() {
  const account = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (item) => item.textContent === "By account",
  )!;
  await act(async () => account.click());
}

it("lists models by account with the real priority number, or flat by priority", async () => {
  await renderScreen([
    modelEntry("a1", "claude"),
    modelEntry("b1", "codex"),
    modelEntry("a2", "claude"),
  ]);
  await openTab("Models & order");
  expect(container.querySelectorAll('[aria-label^="Reorder model"]')).toHaveLength(3);
  await showAccountView();
  const group = (label: string) =>
    container.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)!;
  const claude = group("Default account");
  expect(claude).not.toBeNull();
  // The second claude row keeps priority 3 although it is the second row of its account.
  expect(
    [...claude.querySelectorAll('[aria-label^="Remove model"]')].map((item) =>
      item.getAttribute("aria-label"),
    ),
  ).toEqual(["Remove model 1", "Remove model 3"]);
  expect(container.querySelector('[aria-label^="Reorder model"]')).toBeNull();
  const priority = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (item) => item.textContent === "Priority",
  )!;
  await act(async () => priority.click());
  expect(container.querySelectorAll('[aria-label^="Reorder model"]')).toHaveLength(3);
  expect(container.querySelector('[role="group"][aria-label="Default account"]')).toBeNull();
});

it("removes every model of an account from its header menu", async () => {
  await renderScreen([
    modelEntry("a1", "claude"),
    modelEntry("b1", "grok"),
    modelEntry("a2", "claude"),
  ]);
  await openTab("Models & order");
  await showAccountView();
  await act(async () =>
    container.querySelector<HTMLElement>('button[aria-label^="More for Default account"]')!.click(),
  );
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (candidate) => candidate.textContent?.includes("Remove this account's models"),
  )!;
  await act(async () => item.click());
  expect(container.querySelectorAll("[data-entry-id]")).toHaveLength(1);
  expect(container.querySelector('[data-entry-id="b1"]')).not.toBeNull();
});

it("removes the selected models in bulk and clears the selection with Escape", async () => {
  await renderScreen([
    modelEntry("a1", "claude"),
    modelEntry("b1", "grok"),
    modelEntry("a2", "claude"),
  ]);
  await openTab("Models & order");
  const box = (n: number) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="Select model ${n}"]`)!;
  await act(async () => box(1).click());
  await act(async () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Select model 3"]')!.click(),
  );
  expect(container.querySelector('[role="toolbar"]')?.textContent).toContain("2 selected");
  await act(async () => {
    box(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(container.querySelector('[role="toolbar"]')).toBeNull();
  await act(async () => box(1).click());
  await act(async () =>
    [...container.querySelectorAll<HTMLElement>('[role="toolbar"] button')]
      .find((item) => item.textContent === "Remove")!
      .click(),
  );
  expect(container.querySelectorAll("[data-entry-id]")).toHaveLength(2);
  expect(container.querySelector('[role="toolbar"]')).toBeNull();
});

it("edits one group model's effort and speed and saves them with the draft", async () => {
  saves.length = 0;
  await renderScreen(
    [modelEntry("s1", "grok")],
    [{ id: "p", name: "Fast pool", entryIds: ["s1"] }],
  );
  await openTab("Groups");
  await act(async () => picker.onSettingsChange({ effort: "high", fast: "true" }));
  const save = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Save changes",
  );
  await act(async () => save!.click());
  expect(saves[0]!.routing.pools[0]).toMatchObject({
    memberSettings: { s1: { effort: "high", fast: "true" } },
  });
  expect(saves[0]!.routing.pools[0]!.effort).toBeUndefined();
});

it("splits models into work, personal and shared lists by account kind", async () => {
  saves.length = 0;
  await renderScreen([
    modelEntry("s1", "cursor"),
    modelEntry("w1", "claude", "work"),
    modelEntry("p1", "codex", "own"),
    modelEntry("s2", "claude"),
  ]);
  await openTab("Models & order");
  expect(headings().slice(0, 4)).toEqual([
    "Model priority",
    "Work accounts",
    "Personal accounts",
    "Shared models",
  ]);
  expect(container.querySelectorAll('[aria-label^="Remove model"]')).toHaveLength(4);
  // Each list numbers its own rows from 1. The legacy default account is Personal.
  const labels = [...container.querySelectorAll('[aria-label^="Remove model"]')].map((item) =>
    item.getAttribute("aria-label"),
  );
  expect(labels).toEqual(["Remove model 1", "Remove model 1", "Remove model 2", "Remove model 1"]);
});

it("uses one All models title when no entry has a resolvable provider account", async () => {
  await renderScreen([modelEntry("s1", "cursor"), modelEntry("s2", "claude", "missing")]);
  await openTab("Models & order");
  expect(headings().slice(0, 2)).toEqual(["Model priority", "All models"]);
  expect(headings()).not.toContain("Work accounts");
  expect(headings()).not.toContain("Personal accounts");
  expect(headings()).not.toContain("Shared models");
});

it("saves a job choice and a model edit together with one Save", async () => {
  saves.length = 0;
  await renderScreen(
    [modelEntry("w1", "claude", "work"), modelEntry("s1", "grok")],
    [{ id: "p", name: "Fast pool", entryIds: ["s1"] }],
  );
  const choice = container.querySelector<HTMLElement>(
    'button[aria-label^="Model for Task worker"]',
  );
  expect(choice, "Task worker choice").toBeTruthy();
  await act(async () => choice!.click());
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) =>
    item.textContent?.includes("Fast pool"),
  );
  expect(option, "Fast pool option").toBeTruthy();
  await act(async () => option!.click());
  await openTab("Models & order");
  await act(() => picker.onChange("codex", "gpt-new"));
  expect(container.textContent).toContain("unsaved change");
  const save = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Save changes",
  );
  expect(save, "Save").toBeTruthy();
  await act(async () => save!.click());
  expect(saves).toHaveLength(1);
  expect(saves[0]!.routing.roles["task.worker"]).toEqual({ kind: "pool", poolId: "p" });
  expect(saves[0]!.routing.entries.some((item) => item.model === "gpt-new")).toBe(true);
  expect(
    [...container.querySelectorAll("button")].filter((item) => item.textContent === "Save changes"),
  ).toHaveLength(1);
});
