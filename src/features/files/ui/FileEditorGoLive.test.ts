// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import type * as TauriCore from "@tauri-apps/api/core";
import { Storage, type Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileEditor } from "./FileEditor";
import { setRemoteCommandRunner, setRemoteMachineResolver } from "../../../platform/tauri/fs";
import { saveExplorerMapping } from "../../../shared/lib/remoteExplorerPaths";
import {
  getDomainLanguagePreference,
  getLanguagePreference,
  setDomainLanguagePreference,
  setLanguagePreference,
} from "../../../shared/i18n";
import { invalidateWatchedFiles } from "../model/fileWatch";
import { showErrorDetails } from "./errorDetails.test-support";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof TauriCore>()),
  convertFileSrc: (path: string, protocol: string) => `http://${protocol}.localhost/${path}`,
  invoke: async (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args),
}));

describe("HTML Go Live", () => {
  let root: Root;
  let container: HTMLDivElement;
  let disk: string;
  let saveError: boolean;
  let chromeError: boolean;

  beforeEach(() => {
    (window as unknown as Window).happyDOM.settings.disableIframePageLoading = true;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const storage = new Storage();
    storage.setItem("bycoda.formatOnSave", "0");
    storage.setItem("bycoda.autosave", "0");
    vi.stubGlobal("localStorage", storage);
    disk = "<h1>Hello</h1>\r\n";
    saveError = false;
    chromeError = false;
    bridge.invoke.mockReset();
    bridge.invoke.mockImplementation((command, args) => {
      if (command === "read_text_file") return disk;
      if (command === "create_html_preview") return "preview-token";
      if (command === "close_html_preview" || command === "reveal_path") return;
      if (command === "stat_files" || command === "git_conflicts") return [];
      if (command === "write_text_file") {
        if (saveError) throw new Error("Disk full");
        disk = args.content;
        return;
      }
      if (command === "open_html_in_chrome") {
        if (chromeError) throw new Error("Google Chrome is not installed");
        return;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    setRemoteCommandRunner(async (command, args) => bridge.invoke(command, args));
    setRemoteMachineResolver(async (id) => ({ id: "owner-" + id }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    setRemoteCommandRunner(async () => {
      throw new Error("No remote test connection");
    });
    vi.unstubAllGlobals();
  });

  async function render(path = "/repo/store/gallery.html", source = true, active = true) {
    await act(async () =>
      root.render(
        createElement(FileEditor, {
          path,
          cwd: "/repo",
          active,
          onDirtyChange: () => {},
        }),
      ),
    );
    if (source)
      await act(async () => {
        [...container.querySelectorAll<HTMLButtonElement>('button, [role="tab"]')]
          .find((item) => item.textContent === "Source")
          ?.click();
      });
    // Edits only count once the file's saved text has loaded into the editor;
    // a busy runner can mount the editor before that read resolves.
    await act(async () =>
      vi.waitFor(() => {
        expect(container.querySelector(".cm-editor")).not.toBeNull();
        if (source)
          expect(container.querySelector(".cm-editor .cm-content")?.textContent).toMatch(/\S/);
      }),
    );
  }
  const button = () =>
    [...container.querySelectorAll<HTMLButtonElement>('button, [role="tab"]')].find(
      (item) => item.getAttribute("aria-label") === "Open in Chrome",
    );
  const opened = () =>
    bridge.invoke.mock.calls.filter(([command]) => command === "open_html_in_chrome");
  async function edit() {
    await act(async () => {
      const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
      view.dispatch({ changes: { from: 4, to: 9, insert: "Updated" } });
    });
  }
  async function click() {
    await act(async () => button()!.click());
  }

  it("opens HTML in an isolated live preview and retains edits across view changes", async () => {
    await render("/repo/store/live-preview.html", false);
    const iframe = () =>
      container.querySelector<HTMLIFrameElement>('iframe[title="HTML live preview"]');
    expect(iframe()?.src).toBe("http://html-preview.localhost/preview-token/index.html");
    expect(iframe()?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(iframe()?.closest("[data-markdown-view-active]")).not.toBeNull();
    expect(bridge.invoke).toHaveBeenCalledWith("create_html_preview", {
      token: expect.any(String),
      path: "/repo/store/live-preview.html",
      content: expect.stringContaining("<h1>Hello</h1>\n"),
    });
    const select = async (label: string) => {
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('button, [role="tab"]')]
          .find((item) => item.getAttribute("aria-label") === label || item.textContent === label)!
          .click(),
      );
    };
    await select("Source");
    await edit();
    await select("Preview");
    // A file-watch check may read the unchanged file in between.
    expect(bridge.invoke).toHaveBeenCalledWith("create_html_preview", {
      token: expect.any(String),
      path: "/repo/store/live-preview.html",
      content: expect.stringContaining("<h1>Updated</h1>\n"),
    });
    expect(bridge.invoke).toHaveBeenCalledWith("close_html_preview", {
      token: "preview-token",
    });
    const folder = [...container.querySelectorAll<HTMLButtonElement>('button, [role="tab"]')].find(
      (item) => /Reveal in|Open containing folder/.test(item.getAttribute("aria-label") ?? ""),
    );
    expect(folder).toBeDefined();
    await act(async () => folder!.click());
    expect(bridge.invoke).toHaveBeenCalledWith("reveal_path", {
      path: "/repo/store/live-preview.html",
    });
  });

  it("keeps the live preview running while focus moves to another pane", async () => {
    const path = "/repo/store/focus-preview.html";
    await render(path, false);
    const frame = container.querySelector('iframe[title="HTML live preview"]');
    expect(frame).not.toBeNull();
    await render(path, false, false);
    expect(container.querySelector('iframe[title="HTML live preview"]')).toBe(frame);
    await render(path, false, true);
    expect(container.querySelector('iframe[title="HTML live preview"]')).toBe(frame);
    const calls = (command: string) =>
      bridge.invoke.mock.calls.filter(([name]) => name === command).length;
    expect(calls("create_html_preview")).toBe(1);
    expect(calls("close_html_preview")).toBe(0);
  });

  it("reveals a mapped remote HTML file locally and browses an unmapped one", async () => {
    saveExplorerMapping("remote://mac/Users/dev", "Z:/dev");
    const remote = "remote://mac/Users/dev/site/index.html";
    await render(remote, false);
    const reveal = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
        /Reveal in|Open containing folder/.test(item.getAttribute("aria-label") ?? ""),
      );
    expect(reveal()?.disabled).toBe(false);
    await act(async () => reveal()!.click());
    expect(bridge.invoke).toHaveBeenCalledWith("reveal_path", { path: "Z:/dev/site/index.html" });

    const unmapped = "remote://other/Users/dev/site/index.html";
    const base = bridge.invoke.getMockImplementation()!;
    bridge.invoke.mockImplementation((command, args) =>
      command === "browse_dir"
        ? { path: "remote://other/Users/dev/site", parent: null, entries: [], canOpenFiles: true }
        : base(command, args),
    );
    bridge.invoke.mockClear();
    await render(unmapped, false);
    await act(async () => reveal()!.click());
    expect(bridge.invoke).toHaveBeenCalledWith("browse_dir", { path: unmapped, containing: true });
    expect(bridge.invoke).toHaveBeenCalledWith("remote_open_live_folder", {
      machineId: "owner-other",
      environmentId: "other",
      path: "/Users/dev/site",
    });
    expect(bridge.invoke).not.toHaveBeenCalledWith("reveal_path", expect.anything());
  });

  it("refreshes the live view when the agent changes the HTML on disk", async () => {
    const path = "/repo/store/watched-preview.html";
    await render(path, false);
    disk = "<h1>Changed by agent</h1>";
    await act(async () => {
      invalidateWatchedFiles([path]);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(bridge.invoke).toHaveBeenCalledWith("create_html_preview", {
      token: expect.any(String),
      path,
      content: expect.stringContaining(disk),
    });
  });

  it.each(["gallery.html", "gallery.HTM"])("opens the selected %s in Chrome", async (name) => {
    const path = `/repo/store/${name}`;
    await render(path);
    await click();
    expect(opened()).toEqual([["open_html_in_chrome", { path }]]);
  });

  it("saves the edited document with its line endings before opening", async () => {
    await render();
    await edit();
    await click();
    expect(disk).toBe("<h1>Updated</h1>\r\n");
    const commands = bridge.invoke.mock.calls.map(([command]) => command);
    expect(commands.indexOf("write_text_file")).toBeLessThan(
      commands.indexOf("open_html_in_chrome"),
    );
    expect(container.textContent).toContain("Saved");
  });

  it("saves unsaved edits when a watch event finds the disk unchanged", async () => {
    await render();
    await edit();
    await act(async () => invalidateWatchedFiles(["/repo/store/gallery.html"]));
    await click();
    expect(disk).toBe("<h1>Updated</h1>\r\n");
    expect(opened()).toHaveLength(1);
  });

  it("keeps unsaved edits and Chrome closed when the file really changed on disk", async () => {
    await render();
    await edit();
    disk = "<h1>Changed elsewhere</h1>\r\n";
    await act(async () => invalidateWatchedFiles(["/repo/store/gallery.html"]));
    await click();
    expect(disk).toBe("<h1>Changed elsewhere</h1>\r\n");
    expect(opened()).toHaveLength(0);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t open Chrome",
    );
    await showErrorDetails(container);
    expect(document.body.textContent).toContain("changed on disk");
  });

  it("keeps Chrome closed when saving fails", async () => {
    await render();
    await edit();
    saveError = true;
    await click();
    expect(opened()).toHaveLength(0);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t open Chrome",
    );
    await showErrorDetails(container, "Couldn’t open Chrome");
    expect(document.body.textContent).toContain("Save the file successfully");
    expect(container.textContent).toContain("Save failed");
    await showErrorDetails(container, "Save failed");
    expect(document.body.textContent).toContain("Disk full");
  });

  it("shows Chrome errors and allows retry", async () => {
    await render();
    chromeError = true;
    await click();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t open Chrome",
    );
    await showErrorDetails(container);
    expect(document.body.textContent).toContain("Chrome is not installed");
    chromeError = false;
    await click();
    expect(opened()).toHaveLength(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not offer Go Live for other file types", async () => {
    await render("/repo/script.js");
    expect(button()).toBeUndefined();
  });

  it("launches remote HTML through its owning computer without passing a remote URI to Chrome", async () => {
    await render("remote://machine/repo/gallery.html");
    await act(async () => button()!.click());
    expect(bridge.invoke).toHaveBeenCalledWith("remote_open_html_in_chrome", {
      machineId: "owner-machine",
      environmentId: "machine",
      path: "/repo/gallery.html",
    });
    expect(opened()).toHaveLength(0);
  });
  it("localizes HTML reveal labels after changing language", async () => {
    const previousLanguage = getLanguagePreference();
    const previousTechnicalLanguage = getDomainLanguagePreference("technical");
    try {
      await act(async () => {
        await setDomainLanguagePreference("technical", "app");
      });
      await render();
      await act(async () => {
        await setLanguagePreference("tr");
      });
      const labels = [...container.querySelectorAll("button")].map((action) =>
        action.getAttribute("aria-label"),
      );
      expect(labels).not.toContain("Open containing folder");
      expect(labels).not.toContain("Reveal in File Explorer");
      expect(labels).not.toContain("Reveal in Finder");
      expect(
        labels.some(
          (label) =>
            label?.toLocaleLowerCase("tr").includes("klasör") ||
            label?.includes("Finder") ||
            label?.includes("Gezgini"),
        ),
      ).toBe(true);
    } finally {
      await act(async () => {
        await setDomainLanguagePreference("technical", previousTechnicalLanguage);
        await setLanguagePreference(previousLanguage);
      });
    }
  });
});
