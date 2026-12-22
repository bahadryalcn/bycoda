// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";
import { TranscriptSessionId } from "./TranscriptSessionId";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const copyText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
const openWorkspaceUrl = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("../../connections/model/workspaceUrls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../connections/model/workspaceUrls")>();
  openWorkspaceUrl.mockImplementation(actual.openWorkspaceUrl as never);
  return { ...actual, openWorkspaceUrl, publicLinkSource: async () => "http://localhost:3000" };
});
vi.mock("../../connections/ui/ProjectTunnelDialog", async () => {
  const { createElement } = await import("react");
  return {
    ProjectTunnelDialog: ({ localUrl }: { localUrl: string }) =>
      createElement("div", { "data-sharing-url": localUrl }),
  };
});
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText }));
vi.mock("../../../platform/tauri/openExternal", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/openExternal")>()),
  openExternal,
}));

describe("markdown navigation and copy", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    openExternal.mockClear();
    copyText.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(texts: string[], sessionId?: string) {
    await act(async () =>
      root.render(
        createElement(
          TranscriptSessionId.Provider,
          { value: sessionId },
          texts.map((text, key) => createElement(AgentMarkdown, { key, text })),
        ),
      ),
    );
  }

  it("opens an autolinked email address with the mail client", async () => {
    await render(["Write to me@example.com today."]);
    const link = container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]')!;
    await act(async () => link.click());
    expect(openExternal).toHaveBeenCalledWith("mailto:me@example.com");
  });

  it.each([
    "https://example.com/resend/webhook?mode=test&source=chat",
    "http://localhost:3000/docs",
    "mailto:help@example.com",
  ])("opens a complete URL written as inline code: %s", async (url) => {
    await render([`Address: \`${url}\`.`]);
    const anchor = container.querySelector<HTMLAnchorElement>("a[href]");
    expect(anchor?.getAttribute("href")).toBe(url);
    expect(anchor?.querySelector("code")?.textContent).toBe(url);
    await act(async () => anchor?.click());
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("copies the inline text itself and reports the clipboard result in one tooltip", async () => {
    const url = "https://example.com/resend/webhook?mode=test&source=chat";
    const values = ["demo.ecvirtualclinic.com", "100.106.53.9", "RESEND_API_KEY"];
    await render([`Use ${values.map((value) => `\`${value}\``).join(", ")}, and \`${url}\`.`]);
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.map((button) => button.textContent)).toEqual(values);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    copyText.mockRejectedValueOnce(new Error("Clipboard denied"));
    await act(async () => buttons[0].click());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Copy failed. Try again.");
    const write = Promise.withResolvers<void>();
    copyText.mockReturnValueOnce(write.promise);
    await act(async () => buttons[0].click());
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => write.resolve());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Copied");
    for (const [index, value] of values.entries()) {
      await act(async () => buttons[index].querySelector("code")?.click());
      expect(copyText).toHaveBeenLastCalledWith(value);
      const tips = document.querySelectorAll('[role="tooltip"]');
      expect(tips).toHaveLength(1);
      expect(tips[0].textContent).toBe("Copied");
    }
    expect(openExternal).not.toHaveBeenCalled();
  });

  it.each([
    () => new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    () =>
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
  ])(
    "copies an inline link from its context menu and dismisses feedback on Escape",
    async (openMenu) => {
      const url = "https://example.com/inline-code";
      await render([`Address: \`${url}\`.`]);
      const link = container.querySelector<HTMLAnchorElement>("a[data-inline-code-link]")!;
      await act(async () => link.dispatchEvent(openMenu()));
      const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
      expect(item.textContent).toContain("Copy link");
      await act(async () => item.click());
      expect(copyText).toHaveBeenCalledExactlyOnceWith(url);
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Copied");
      await act(async () => {
        link.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      expect(openExternal).not.toHaveBeenCalled();
    },
  );

  it("keeps commands, unsupported schemes and malformed session links literal", async () => {
    await render([
      "`curl https://example.com` `javascript:alert(1)` `https:///example.com` " +
        "`https://link.bycoda.codes/session/v2/host/env/session` `https://example.com and more`",
    ]);
    expect(container.querySelectorAll("a[href]")).toHaveLength(0);
    expect(container.querySelectorAll("code")).toHaveLength(5);
  });

  it("keeps a Markdown link's code label within its original destination", async () => {
    await render(["[`https://example.com/label`](https://example.com/target)"]);
    const anchor = container.querySelector<HTMLAnchorElement>("a[href]");
    expect(anchor?.getAttribute("href")).toBe("https://example.com/target");
    expect(anchor?.querySelector("code")?.textContent).toBe("https://example.com/label");
    expect(anchor?.querySelector("a, button, [role=link]")).toBeNull();
    await act(async () => anchor?.click());
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/target");
  });

  it("copies an inline table value directly from its code chip without extra copy icons or export noise", async () => {
    const text = "Outside `same.value`.\n\n| Event |\n| --- |\n| `email.bounced` |";
    await render([text]);
    expect(container.querySelector('button[aria-label="Copy value"]')).toBeNull();
    await render([text], "copy-test");
    expect(container.querySelector('button[aria-label="Copy value"]')).toBeNull();
    const cell = container.querySelector("td")!;
    const copyCode = cell.querySelector<HTMLButtonElement>("button[data-inline-code-value]")!;
    expect(copyCode.textContent).toBe("email.bounced");
    copyText.mockClear();
    await act(async () => copyCode.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith("email.bounced");
    const tips = document.querySelectorAll('[role="tooltip"]');
    expect(tips).toHaveLength(1);
    expect(tips[0].textContent).toBe("Copied");
    const copyTable = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy table as Markdown"]',
    );
    await act(async () => copyTable?.click());
    expect(copyText.mock.lastCall?.[0]).toContain("| email.bounced |");
    expect(copyText.mock.lastCall?.[0]).not.toContain("Copied");
  });

  it("scrolls a footnote link to the footnote in its own message", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    // Both replies number their footnote 1, so their target ids collide.
    await render([
      "First claim[^1]\n\n[^1]: First source\n",
      "Second claim[^1]\n\n[^1]: Second source\n",
    ]);
    const messages = container.querySelectorAll(".agent-markdown");
    const reference = messages[1].querySelector<HTMLAnchorElement>("a[data-footnote-ref]")!;
    await act(async () => reference.click());
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].textContent).toContain("Second source");
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens protocol-less www Markdown links in the browser instead of treating them as files", async () => {
    await render(["Read [the docs](www.example.com/docs) today."]);
    const anchor = container.querySelector<HTMLAnchorElement>("a[href]");
    expect(anchor?.getAttribute("href")).toBe("https://www.example.com/docs");
    await act(async () => anchor?.click());
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://www.example.com/docs");
  });
});

describe("server link menu", () => {
  const cwd = "remote://owner/home/me/app";
  const url = "http://localhost:3000/docs";
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    openWorkspaceUrl.mockClear();
    copyText.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function pick(text: string, label: string, project = cwd) {
    await act(async () => root.render(createElement(AgentMarkdown, { text, cwd: project })));
    const anchor = container.querySelector<HTMLAnchorElement>("a[href]")!;
    await act(async () => {
      anchor.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent === label,
    );
    await act(async () => item?.click());
    return item;
  }

  it.each([`[docs](${url})`, `\`${url}\``])("opens and copies the link: %s", async (text) => {
    await pick(text, "Open");
    expect(openWorkspaceUrl).toHaveBeenCalledWith(cwd, url, undefined);
    await pick(text, "Copy link");
    expect(copyText).toHaveBeenCalledWith(url);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("creates a public link through the sharing dialog", async () => {
    await pick(`[docs](${url})`, "Create public link…");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-sharing-url]")?.getAttribute("data-sharing-url")).toBe(
        "http://localhost:3000",
      ),
    );
  });

  it("offers no menu for a project on this computer", async () => {
    expect(await pick(`[docs](${url})`, "Copy link", "/repo")).toBeUndefined();
  });
});
