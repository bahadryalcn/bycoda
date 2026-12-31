// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ list: vi.fn(), status: vi.fn(), start: vi.fn(), cancel: vi.fn() }));
vi.mock("../model/localDictationModels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/localDictationModels")>()),
  localDictationModels: api,
}));
import { LocalDictationModels } from "./LocalDictationModels";
import { loadVoiceSettings } from "../model/voiceSettings";
import { setLanguagePreference, t } from "../../../shared/i18n";
import { RevealedSetting } from "../../../shared/ui/settings";

it("lists owned models and prevents duplicate actions while starting a job", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.list.mockResolvedValue([
    { id: "small", label: "Whisper small", path: "owned/small", installed: false },
  ]);
  api.status.mockResolvedValue({ state: "idle" });
  let finish!: (value: { state: "working" }) => void;
  api.start.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        createElement(LocalDictationModels, { settings: loadVoiceSettings(), change: vi.fn() }),
      );
    });
    expect(container.textContent).toContain("Whisper small");
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Download",
    )!;
    await act(async () => {
      button.click();
    });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(api.start).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({ state: "working" });
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("translates known Host job and action errors into Turkish before opening Details", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("tr");
  api.list.mockResolvedValue([
    { id: "small", label: "Whisper small", path: "owned/small", installed: false },
  ]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const renderWithStatus = async (detail: string) => {
    api.status.mockResolvedValue({ state: "error", detail });
    await act(async () => root.render(null));
    await act(async () =>
      root.render(
        createElement(LocalDictationModels, {
          settings: loadVoiceSettings(),
          change: vi.fn(),
        }),
      ),
    );
  };
  try {
    const cases: [string, string][] = [
      [
        "Not enough disk space for the model download. Free space and try again.",
        "Model indirmesi için yeterli disk alanı yok. Yer açıp tekrar deneyin.",
      ],
      [
        "The download stalled: no data arrived for several minutes. Check the connection and try again.",
        "İndirme durakladı: birkaç dakikadır veri gelmedi. Bağlantıyı kontrol edip tekrar deneyin.",
      ],
      [
        "Installing GGUF dictation models requires npm on this computer.",
        "GGUF dikte modellerini yüklemek için bu bilgisayarda npm gerekir.",
      ],
      [
        "A downloaded model file failed verification. Delete the partial model and download it again.",
        "İndirilen bir model dosyası doğrulamadan geçemedi. Kısmi modeli silip tekrar indirin.",
      ],
      [
        "A downloaded model file failed verification. Try downloading it again.",
        "İndirilen bir model dosyası doğrulamadan geçemedi. Tekrar indirmeyi deneyin.",
      ],
      [
        "Downloaded model is incomplete. Download it again to repair it.",
        "İndirilen model eksik. Onarmak için tekrar indirin.",
      ],
      // Retain old wording for older Hosts.
      ["Downloaded model is incomplete.", "İndirilen model eksik."],
    ];
    for (const [english, turkish] of cases) {
      await renderWithStatus(english);
      expect(container.textContent).toContain(turkish);
      expect(container.textContent).not.toContain(english);
    }

    // The GGUF installer names the failed step: translated headline, specifics behind Details.
    for (const suffix of [
      "(npm install timed out).",
      "(npm install failed with exit code 1): npm error code ENOTFOUND",
    ]) {
      const english = "Could not install the local GGUF dictation runtime";
      await renderWithStatus(`${english} ${suffix}`);
      expect(container.textContent).toContain(t(`${english}.`));
      expect(container.textContent).not.toContain(english);
      expect(container.textContent).toContain(t("Details"));
    }

    // Dynamic/unknown Host detail stays behind Details with the generic Turkish headline.
    await renderWithStatus("Could not download the model (HTTP 503).");
    expect(container.textContent).toContain(t("Model action failed."));
    expect(container.textContent).not.toContain("HTTP 503");

    // Rejected start action also translates known sentences.
    api.start.mockRejectedValue(new Error("Disconnect voice before managing models."));
    const download = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === t("Download"),
    )!;
    await act(async () => download.click());
    expect(container.textContent).toContain(
      "Modelleri yönetmeden önce sesli görüşmeyi sonlandırın.",
    );
    expect(container.textContent).not.toContain("Disconnect voice before managing models.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    await setLanguagePreference("en");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

describe("model action recovery", () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLDivElement;
  let job: { state: string; id?: string; action?: string; detail?: string };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    job = { state: "idle" };
    api.list.mockResolvedValue([
      { id: "small", label: "Whisper small", path: "owned/small", installed: true },
      { id: "turbo", label: "Whisper turbo", path: "owned/turbo", installed: false },
    ]);
    api.status.mockImplementation(async () => job);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });
  async function render(change = vi.fn(), path = "") {
    await act(async () =>
      root.render(
        createElement(LocalDictationModels, {
          settings: { ...loadVoiceSettings(), dictationLocalModelPath: path },
          change,
        }),
      ),
    );
  }
  async function click(text: string, scope: ParentNode = document) {
    const button = [...scope.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === text,
    )!;
    expect(button, text).toBeTruthy();
    await act(async () => button.click());
  }
  const row = (id: string) => host.querySelector(`[data-setting-id="dictation-local-${id}"]`)!;
  /** Opens a row's overflow menu and picks one item. */
  async function chooseAction(trigger: string, item: string) {
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${trigger}"]`)!;
    expect(button, trigger).toBeTruthy();
    await act(async () => button.click());
    const entry = [...document.querySelectorAll('[role="menuitem"]')].find(
      (node) => node.textContent?.trim() === item,
    ) as HTMLElement;
    expect(entry, item).toBeTruthy();
    await act(async () => entry.click());
  }
  it("confirms named local-file deletion and never deletes on opening or cancel", async () => {
    api.start.mockImplementation(
      async () => (job = { state: "working", id: "small", action: "delete" }),
    );
    await render();
    await chooseAction("Actions for Whisper small", "Delete");
    expect(document.body.textContent).toContain("Delete Whisper small?");
    expect(document.body.textContent).toContain("You can download it again");
    expect(api.start).not.toHaveBeenCalled();
    await click("Cancel", document.querySelector('[role="dialog"]')!);
    expect(api.start).not.toHaveBeenCalled();
    await chooseAction("Actions for Whisper small", "Delete");
    await click("Delete", document.querySelector('[role="dialog"]')!);
    expect(api.start).toHaveBeenCalledOnce();
    expect(api.start.mock.calls[0].slice(0, 2)).toEqual(["delete", "small"]);
    expect(row("small").textContent).toContain("Deleting");
  });
  it("shows deferred initiating action, blocks duplicates, and names resumed jobs", async () => {
    let finish!: (value: typeof job) => void;
    api.start.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await render();
    await click("Download", host);
    expect(row("turbo").textContent).toContain("Downloading");
    const initiating = host.querySelector(
      '[data-setting-id="dictation-local-turbo"] button:not([aria-label="Help"])',
    )!;
    expect(initiating.getAttribute("aria-label")).toContain("Downloading");
    expect(initiating.getAttribute("aria-disabled")).toBe("true");
    await act(async () => (initiating as HTMLButtonElement).click());
    expect(api.start).toHaveBeenCalledOnce();
    job = { state: "working", id: "turbo", action: "download" };
    await act(async () => finish(job));
    await act(async () => root.render(null));
    await render();
    expect(row("turbo").textContent).toContain("Downloading");
    expect(api.start).toHaveBeenCalledOnce();
  });
  it("keeps cancellation errors and shows requested cancellation until terminal status", async () => {
    job = { state: "working", id: "small", action: "test" };
    api.cancel.mockRejectedValueOnce(new Error("offline"));
    await render();
    await click("Cancel", host);
    expect(host.textContent).toContain("Could not request cancellation");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(host.textContent).toContain("Could not request cancellation");
    api.cancel.mockResolvedValue(job);
    await click("Cancel", host);
    expect(host.textContent).toContain("Cancellation requested");
    expect(
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === "Cancellation requested")!
        .getAttribute("aria-disabled"),
    ).toBe("true");
    job = { state: "ready", id: "small", action: "test" };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(host.textContent).toContain("Ready");
    expect(host.textContent).not.toContain("Cancellation requested");
  });
  it("replaces stale start error detail when a later refresh fails after changing selection", async () => {
    api.start.mockRejectedValueOnce(new Error("Disconnect voice before managing models."));
    await render(vi.fn(), "");
    await chooseAction("Actions for Whisper small", "Test model load");
    expect(host.textContent).toContain("Disconnect voice before managing models.");

    // Changing dictationLocalModelPath reruns refresh without unmounting; a failed list must show its own error and detail.
    api.list.mockRejectedValueOnce(new Error("host list timed out"));
    await render(vi.fn(), "owned/small");
    expect(host.textContent).toContain("Could not load local models.");
    expect(host.textContent).not.toContain("Disconnect voice before managing models.");
    const details = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Details",
    );
    expect(details).toBeTruthy();
    await act(async () => details!.click());
    expect(document.body.textContent).toContain("host list timed out");
    expect(document.body.textContent).not.toContain("Disconnect voice before managing models.");
  });
  it("keeps cancel failure detail across normal polls without substituting stale start detail", async () => {
    api.start.mockRejectedValueOnce(new Error("Disconnect voice before managing models."));
    await render(vi.fn(), "");
    await chooseAction("Actions for Whisper small", "Test model load");
    expect(host.textContent).toContain("Disconnect voice before managing models.");

    // A later refresh discovers a working job started elsewhere.
    job = { state: "working", id: "small", action: "test" };
    await render(vi.fn(), "owned/small");
    api.cancel.mockRejectedValueOnce(new Error("cancel rpc rejected"));
    await click("Cancel", host);
    expect(host.textContent).toContain("Could not request cancellation. Try again.");
    expect(host.textContent).not.toContain("Disconnect voice before managing models.");

    // A normal poll must preserve both the cancel notice and its own detail.
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(host.textContent).toContain("Could not request cancellation. Try again.");
    const details = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Details",
    );
    expect(details).toBeTruthy();
    await act(async () => details!.click());
    expect(document.body.textContent).toContain("cancel rpc rejected");
    expect(document.body.textContent).not.toContain("Disconnect voice before managing models.");
  });
  it("preserves and masks direct string rejections from list and cancel RPCs", async () => {
    await render(vi.fn(), "");
    api.list.mockRejectedValueOnce(
      "Host RPC failed for ada@example.com token=secret-value-12345 at /Users/ada/models",
    );
    await render(vi.fn(), "owned/small");
    expect(host.textContent).toContain("Could not load local models.");
    const listDetails = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Details",
    );
    expect(listDetails).toBeTruthy();
    await act(async () => listDetails!.click());
    expect(document.body.textContent).toContain("Host RPC failed");
    expect(document.body.textContent).not.toContain("ada@example.com");
    expect(document.body.textContent).not.toContain("secret-value-12345");
    expect(document.body.textContent).not.toContain("/Users/ada/models");

    // Close popover, discover working job, and reject cancel with a direct string.
    await act(async () => listDetails!.click());
    job = { state: "working", id: "small", action: "test" };
    await render(vi.fn(), "");
    api.cancel.mockRejectedValueOnce("cancel denied for Bearer super-secret-token");
    await click("Cancel", host);
    expect(host.textContent).toContain("Could not request cancellation. Try again.");
    const cancelDetails = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Details",
    );
    expect(cancelDetails).toBeTruthy();
    await act(async () => cancelDetails!.click());
    expect(document.body.textContent).toContain("cancel denied");
    expect(document.body.textContent).not.toContain("super-secret-token");
  });
  it("retains selection until confirmed deletion completes and permits retry after start failure", async () => {
    const change = vi.fn();
    api.start.mockRejectedValueOnce(new Error("Disconnect voice before managing models."));
    await render(change, "owned/small");
    await chooseAction("Actions for Whisper small", "Test model load");
    expect(host.textContent).toContain("Disconnect voice before managing models");
    expect(change).not.toHaveBeenCalled();
    job = { state: "ready", id: "small", action: "delete" };
    api.list.mockResolvedValue([
      { id: "small", label: "Whisper small", path: "owned/small", installed: false },
    ]);
    await act(async () => root.render(null));
    await render(change, "owned/small");
    expect(change).toHaveBeenCalledWith({ dictationLocalModelPath: "" });
  });
  it("keeps observing a running job through a transient poll failure and clears the error on recovery", async () => {
    job = { state: "working", id: "turbo", action: "download" };
    await render();
    expect(row("turbo").textContent).toContain("Downloading");
    api.list.mockRejectedValueOnce(new Error("offline"));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(host.textContent).toContain("Could not load local models.");
    expect(row("turbo").textContent).toContain("Downloading");
    const callsAfterFailure = api.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(api.status.mock.calls.length).toBeGreaterThan(callsAfterFailure);
    expect(host.textContent).not.toContain("Could not load local models.");
    expect(row("turbo").textContent).toContain("Downloading");
  });
  it("stops polling after bounded retries and leaves Try again to re-arm observation", async () => {
    job = { state: "working", id: "turbo", action: "download" };
    await render();
    api.list.mockRejectedValue(new Error("offline"));
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    const callsAtLimit = api.status.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(api.status.mock.calls.length).toBe(callsAtLimit);
    expect(host.textContent).toContain("Could not load local models.");
    api.list.mockResolvedValue([
      { id: "small", label: "Whisper small", path: "owned/small", installed: true },
      { id: "turbo", label: "Whisper turbo", path: "owned/turbo", installed: true },
    ]);
    job = { state: "ready", id: "turbo", action: "download" };
    await click("Try again", host);
    expect(api.status.mock.calls.length).toBeGreaterThan(callsAtLimit);
    expect(host.textContent).not.toContain("Could not load local models.");
    expect(row("turbo").textContent).not.toContain("Downloading");
  });
  it("opens the model manager when search reveals a model row", async () => {
    const settings = { ...loadVoiceSettings(), dictationLocalModelPath: "" };
    await act(async () =>
      root.render(
        createElement(
          RevealedSetting.Provider,
          { value: "dictation-local-turbo" },
          createElement(LocalDictationModels, { settings, change: vi.fn() }),
        ),
      ),
    );
    const details = row("turbo").closest("details")!;
    expect(details.open).toBe(true);
  });
  it("distinguishes same-name formats in both lists, actions and deletion prompts", async () => {
    api.list.mockResolvedValue([
      {
        id: "small",
        label: "Whisper Small",
        format: "faster-whisper",
        path: "owned/small",
        installed: true,
      },
      { id: "gguf", label: "Whisper Small", format: "gguf", path: "owned/gguf", installed: true },
    ]);
    const change = vi.fn();
    await render(change);
    expect(row("small").textContent).toContain("Whisper Small (Faster Whisper)");
    expect(row("gguf").textContent).toContain("Whisper Small (GGUF)");
    await click("Automatic", host);
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((item) => item.textContent?.trim())).toContain(
      "Whisper Small (Faster Whisper)",
    );
    await act(async () =>
      options.find((item) => item.textContent?.trim() === "Whisper Small (GGUF)")!.click(),
    );
    expect(change).toHaveBeenCalledExactlyOnceWith({ dictationLocalModelPath: "owned/gguf" });
    await chooseAction("Actions for Whisper Small (GGUF)", "Delete");
    expect(document.body.textContent).toContain("Delete Whisper Small (GGUF)?");
    await click("Cancel", document.querySelector('[role="dialog"]')!);
    expect(api.start).not.toHaveBeenCalled();
  });
  it("lists every model without paging and keeps the picker to Automatic and installed models", async () => {
    api.list.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) => ({
        id: `m${index}`,
        label: `Model ${index}`,
        path: `owned/m${index}`,
        installed: index === 0,
      })),
    );
    await render();
    expect(
      host.querySelectorAll(
        '[data-setting-id^="dictation-local-m"]:not([data-setting-id="dictation-local-models"])',
      ),
    ).toHaveLength(12);
    expect(host.textContent).not.toContain("Show more");
  });
  it("selects installed models only through the picker while rows keep management actions", async () => {
    const change = vi.fn();
    await render(change, "");
    expect(row("small").querySelectorAll("button")).toHaveLength(1);
    expect(row("small").querySelector('[aria-haspopup="menu"]')).toBeTruthy();
    await click("Automatic", host);
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.textContent?.trim() === "Whisper small",
    )!;
    await act(async () => option.click());
    expect(change).toHaveBeenCalledWith({ dictationLocalModelPath: "owned/small" });
  });
});
