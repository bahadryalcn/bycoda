import { clearRetainedTransactions } from "../../model/retainedTransaction";
// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  EMPTY_MODEL_ROUTING,
  HOST_MODEL_ROUTING,
  type ModelRoutingState,
} from "../../../../shared/model/host-contracts/model-routing";
import { remoteRequest } from "../../../connections/public/connections";
import {
  listMachineLimits,
  saveMachineLimits,
  settingsMachine,
  type MachineLimits,
} from "../../../tasks/public/hostSettings";
import { setupCatalogQuery } from "../../model/smartSetupCatalog";
import { useOrderDraft, useOrderSettings } from "./useOrderDraft";

vi.mock("../../../connections/public/connections", () => ({ remoteRequest: vi.fn() }));
vi.mock("../../../tasks/public/hostSettings", async (original) => ({
  ...(await original<typeof import("../../../tasks/public/hostSettings")>()),
  settingsMachine: vi.fn(),
  listMachineLimits: vi.fn(),
  saveMachineLimits: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const machine = { id: "host", name: "Host", endpoint: "http://localhost", environmentId: "test" };
let hostState: ModelRoutingState;
let hostLimits: MachineLimits;
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let editor: ReturnType<typeof useOrderDraft>;

function Harness() {
  const settings = useOrderSettings(machine.id);
  if (!settings.routing.state || settings.limits.isPending) return null;
  return createElement(DraftHarness, { settings });
}
function DraftHarness({ settings }: { settings: ReturnType<typeof useOrderSettings> }) {
  editor = useOrderDraft(
    settings,
    { routing: settings.routing.state!, limits: settings.limits.data?.state },
    machine.id,
  );
  return null;
}
async function mount() {
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client }, createElement(Harness))),
  );
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(editor).toBeDefined();
  });
}

beforeEach(() => {
  clearRetainedTransactions();
  vi.resetAllMocks();
  hostState = { ...structuredClone(EMPTY_MODEL_ROUTING), version: 4, updatedAt: 1 };
  hostLimits = {
    machineId: "host",
    machineName: "Host",
    maxRunningTasks: 2,
    dailyAgentMinutes: 0,
    usedMinutes: 0,
    limitReached: false,
  };
  vi.mocked(settingsMachine).mockResolvedValue(machine);
  vi.mocked(listMachineLimits).mockImplementation(async () => [hostLimits]);
  vi.mocked(saveMachineLimits).mockImplementation(async (_machine, limits) => {
    hostLimits = { ...hostLimits, ...limits };
    return hostLimits;
  });
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method, input) => {
    if (method === "modelRouting.get") return { state: hostState };
    if (method === "modelRouting.save") {
      const request = input as { expectedVersion: number; draft: typeof EMPTY_MODEL_ROUTING };
      if (request.expectedVersion !== hostState.version)
        throw new Error("Model routing changed; reload before saving.");
      hostState = { ...request.draft, version: hostState.version + 1, updatedAt: 2 };
      return { state: hostState };
    }
    throw new Error(`Unexpected method ${method}`);
  });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  editor = undefined!;
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  client.clear();
});

it("keeps partial editor catalogs separate from the complete catalog for Smart Setup", async () => {
  await mount();
  expect(remoteRequest).toHaveBeenCalledWith(machine.id, "models.list", { progressive: true });
  client.setQueryData(setupCatalogQuery(machine.id, "progressive").queryKey, {
    models: {},
    errors: {},
    pending: ["codex"],
  });
  vi.mocked(remoteRequest).mockResolvedValueOnce({ models: {}, errors: {} });
  const catalog = await client.fetchQuery(setupCatalogQuery(machine.id));
  expect(remoteRequest).toHaveBeenCalledWith(machine.id, "models.list", {});
  expect(catalog.pending).toBeUndefined();
});

it("lets routing save while the work limits read is unavailable", async () => {
  vi.mocked(listMachineLimits).mockRejectedValue(new Error("Limits unavailable"));
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "45" }));
  await act(async () => {
    expect(await editor.save()).toBe(true);
  });
  expect(hostState.defaultMaxRunMinutes).toBe(45);
  expect(saveMachineLimits).not.toHaveBeenCalled();
});

it("saves edits with a persisted unavailable model and rejects a newly selected one", async () => {
  const unavailable = {
    id: "saved-opus",
    harness: "antigravity" as const,
    model: "antigravity:claude-opus-4-6-thinking",
    modelSettings: {},
    unknownLimit: "use" as const,
  };
  hostState.entries = [unavailable];
  client.setQueryData(setupCatalogQuery(machine.id, "progressive").queryKey, {
    models: { antigravity: [{ id: "antigravity:gemini", name: "Gemini" }] },
  });
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "45" }));
  await act(async () => expect(await editor.save()).toBe(true));
  expect(hostState.entries).toEqual([unavailable]);
  expect(hostState.defaultMaxRunMinutes).toBe(45);

  await act(() =>
    editor.change({
      ...editor.draft,
      routing: {
        ...editor.draft.routing,
        entries: [{ ...unavailable, model: "antigravity:missing" }],
      },
    }),
  );
  await act(async () => expect(await editor.save()).toBe(false));
  expect(editor.invalidEntryId).toBe(unavailable.id);
  expect(hostState.entries).toEqual([unavailable]);
});

it("merges the first successful work limits read into an existing routing draft", async () => {
  vi.mocked(listMachineLimits).mockRejectedValue(new Error("Limits unavailable"));
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "45" }));
  await act(async () => {
    client.setQueryData(["model-routing-limits", machine.id], {
      machine,
      state: { ...hostLimits, dailyAgentMinutes: 75 },
    });
  });
  await vi.waitFor(() => expect(editor.draft.limits.dailyAgentMinutes).toBe("75"));
  expect(editor.draft.maxRunMinutes).toBe("45");
  expect(editor.conflict).toBe(false);
});

it("saves routing with captured version and work limits through their client", async () => {
  await mount();
  await act(() =>
    editor.change({
      ...editor.draft,
      maxRunMinutes: "30",
      limits: { maxRunningTasks: "3", dailyAgentMinutes: "120" },
    }),
  );
  await act(() => editor.save());
  expect(remoteRequest).toHaveBeenCalledWith(
    "host",
    "modelRouting.save",
    expect.objectContaining({
      expectedVersion: 4,
      draft: expect.objectContaining({ defaultMaxRunMinutes: 30 }),
    }),
    false,
    true,
  );
  expect(saveMachineLimits).toHaveBeenCalledWith(machine, {
    maxRunningTasks: 3,
    dailyAgentMinutes: 120,
  });
  expect(editor.dirty).toBe(false);
  expect(editor.saved).toBe(true);
});

it("keeps unsaved edits on optimistic conflict and reloads latest only explicitly", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  hostState = { ...hostState, version: 5, defaultMaxRunMinutes: 90 };
  await act(() => editor.save());
  expect(editor.conflict).toBe(true);
  expect(editor.draft.maxRunMinutes).toBe("30");
  expect(saveMachineLimits).not.toHaveBeenCalled();
  await act(() => editor.reload());
  expect(editor.draft.maxRunMinutes).toBe("90");
  expect(editor.conflict).toBe(false);
  expect(editor.dirty).toBe(false);
});

it("treats the Host's machine-coded stale save as a conflict and hides the code", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "modelRouting.save")
      throw new Error("MODEL_ROUTING_CONFLICT: Model routing changed; reload before saving.");
    return { state: hostState };
  });
  await act(() => editor.save());
  expect(editor.conflict).toBe(true);
  expect(editor.error).toBe("Model routing changed; reload before saving.");
  expect(editor.draft.maxRunMinutes).toBe("30");
});

it("keeps Save for a routing failure that only mentions version or changed", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "modelRouting.save") throw new Error("Host version changed its schema.");
    return { state: hostState };
  });
  await act(() => editor.save());
  expect(editor.conflict).toBe(false);
  expect(editor.error).toBe("Host version changed its schema.");
  expect(editor.draft.maxRunMinutes).toBe("30");
  expect(editor.dirty).toBe(true);
});

it("never reports a failed work-limits save after routing was saved as a conflict", async () => {
  await mount();
  await act(() =>
    editor.change({
      ...editor.draft,
      maxRunMinutes: "30",
      limits: { maxRunningTasks: "3", dailyAgentMinutes: "120" },
    }),
  );
  vi.mocked(saveMachineLimits).mockRejectedValue(
    new Error("Unsupported Host version: the settings changed."),
  );
  await act(() => editor.save());
  expect(editor.conflict).toBe(false);
  expect(editor.error).toBe(
    "Models saved; work limits were not saved. Unsupported Host version: the settings changed.",
  );
  expect(editor.draft.limits.maxRunningTasks).toBe("3");
  expect(editor.dirty).toBe(true);
});

it("never reports a limits-only failure carrying the legacy conflict text as a conflict", async () => {
  await mount();
  await act(() =>
    editor.change({ ...editor.draft, limits: { maxRunningTasks: "3", dailyAgentMinutes: "120" } }),
  );
  vi.mocked(saveMachineLimits).mockRejectedValue(
    new Error("Model routing changed; reload before saving."),
  );
  await act(() => editor.save());
  expect(editor.conflict).toBe(false);
  expect(editor.dirty).toBe(true);
});

it("retains draft if conflict reload fails", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  hostState = { ...hostState, version: 5 };
  await act(() => editor.save());
  vi.mocked(listMachineLimits).mockRejectedValue(new Error("Host disconnected"));
  await act(() => editor.reload());
  expect(editor.draft.maxRunMinutes).toBe("30");
  expect(editor.conflict).toBe(true);
  expect(editor.error).toBe("Host disconnected");
});

it("detects background changes without overwriting dirty draft", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  await act(async () => {
    client.setQueryData([HOST_MODEL_ROUTING, "host"], {
      ...hostState,
      version: 5,
      defaultMaxRunMinutes: 90,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(editor.draft.maxRunMinutes).toBe("30");
  expect(editor.conflict).toBe(true);
  await act(() => editor.save());
  expect(remoteRequest).not.toHaveBeenCalledWith(
    "host",
    "modelRouting.save",
    expect.anything(),
    false,
    true,
  );
});

it("carries a dirty draft onto a save that changed only job choices", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "30" }));
  const roles = { "task.worker": { kind: "order" as const } };
  hostState = { ...hostState, version: 5, roles };
  await act(async () => {
    client.setQueryData([HOST_MODEL_ROUTING, "host"], hostState);
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(editor.conflict).toBe(false);
  expect(editor.draft.maxRunMinutes).toBe("30");
  await act(() => editor.save());
  expect(remoteRequest).toHaveBeenCalledWith(
    "host",
    "modelRouting.save",
    expect.objectContaining({
      expectedVersion: 5,
      // Saving drops non-helper "any model, in order" bindings; they are the default.
      draft: expect.objectContaining({ defaultMaxRunMinutes: 30, roles: {} }),
    }),
    false,
    true,
  );
});

it("adopts a background update when clean and clears prior success", async () => {
  await mount();
  await act(async () => {
    client.setQueryData([HOST_MODEL_ROUTING, "host"], {
      ...hostState,
      version: 5,
      defaultMaxRunMinutes: 90,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(editor.draft.maxRunMinutes).toBe("90");
  expect(editor.dirty).toBe(false);
});

it("reports partial acknowledgement and retries only unsaved limits", async () => {
  await mount();
  await act(() =>
    editor.change({
      ...editor.draft,
      maxRunMinutes: "30",
      limits: { ...editor.draft.limits, maxRunningTasks: "3" },
    }),
  );
  vi.mocked(saveMachineLimits).mockRejectedValueOnce(new Error("Host disconnected"));
  await act(() => editor.save());
  expect(editor.error).toContain("Models saved; work limits were not saved.");
  expect(editor.dirty).toBe(true);
  expect(editor.draft.limits.maxRunningTasks).toBe("3");
  expect(editor.conflict).toBe(false);
  await act(() => editor.save());
  expect(
    vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === "modelRouting.save"),
  ).toHaveLength(1);
  expect(saveMachineLimits).toHaveBeenCalledTimes(2);
  expect(editor.dirty).toBe(false);
});

it("blocks double submission and invalid edits without a request", async () => {
  await mount();
  await act(() =>
    editor.change({ ...editor.draft, limits: { ...editor.draft.limits, maxRunningTasks: "0" } }),
  );
  await act(() => editor.save());
  expect(saveMachineLimits).not.toHaveBeenCalled();
  await act(() =>
    editor.change({ ...editor.draft, limits: { ...editor.draft.limits, maxRunningTasks: "3" } }),
  );
  await act(async () => {
    await Promise.all([editor.save(), editor.save()]);
  });
  expect(saveMachineLimits).toHaveBeenCalledTimes(1);
  expect(
    vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === "modelRouting.save"),
  ).toHaveLength(0);
});
it("keeps the submitted limit draft locked until Host acknowledgement", async () => {
  await mount();
  await act(() =>
    editor.change({
      ...editor.draft,
      limits: { ...editor.draft.limits, dailyAgentMinutes: "180" },
    }),
  );
  let release!: (value: MachineLimits) => void;
  vi.mocked(saveMachineLimits).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  let saving!: Promise<unknown>;
  await act(async () => {
    saving = editor.save();
  });
  expect(editor.pending).toBe(true);
  await act(() =>
    editor.change({
      ...editor.draft,
      limits: { ...editor.draft.limits, dailyAgentMinutes: "240" },
    }),
  );
  expect(editor.draft.limits.dailyAgentMinutes).toBe("180");
  await act(async () => {
    release({ ...hostLimits, dailyAgentMinutes: 180 });
    await saving;
  });
  expect(editor.pending).toBe(false);
  expect(editor.draft.limits.dailyAgentMinutes).toBe("180");
  expect(editor.dirty).toBe(false);
});

it("retains a dirty draft and in-flight save across remount", async () => {
  await mount();
  await act(() => editor.change({ ...editor.draft, maxRunMinutes: "35" }));
  await act(async () => root.render(createElement(QueryClientProvider, { client }, null)));
  editor = undefined!;
  await mount();
  expect(editor.draft.maxRunMinutes).toBe("35");
  let finish!: (value: unknown) => void;
  vi.mocked(remoteRequest).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  act(() => {
    void editor.save();
  });
  await act(async () => root.render(createElement(QueryClientProvider, { client }, null)));
  editor = undefined!;
  await mount();
  expect(editor.pending).toBe(true);
  act(() => {
    void editor.save();
  });
  expect(
    vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === "modelRouting.save"),
  ).toHaveLength(1);
  await act(async () => finish({ state: { ...hostState, version: 5, defaultMaxRunMinutes: 35 } }));
  expect(editor.pending).toBe(false);
  expect(editor.saved).toBe(true);
});
