// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}));
const copyText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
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

  async function render(texts: string[]) {
    await act(async () =>
      root.render(texts.map((text, key) => createElement(AgentMarkdown, { key, text }))),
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

  it("copies exact inline values and URLs, with confirmation only after a successful write", async () => {
    const url = "https://example.com/resend/webhook?mode=test&source=chat";
    await render([`Use \`email.bounced\`, \`RESEND_API_KEY\`, and \`${url}\`.`]);
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Copy value",
      "Copy value",
      "Copy link",
    ]);
    copyText.mockRejectedValueOnce(new Error("Clipboard denied"));
    await act(async () => buttons[0].click());
    expect(buttons[0].dataset.copyState).toBe("failed");
    for (const [index, value] of ["email.bounced", "RESEND_API_KEY", url].entries()) {
      await act(async () => buttons[index].click());
      expect(copyText).toHaveBeenLastCalledWith(value);
      expect(buttons[index].dataset.copyState).toBe("copied");
    }
    expect(openExternal).not.toHaveBeenCalled();
  });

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

  it("copies table cells without including inline clipboard feedback", async () => {
    await render(["| Event |\n| --- |\n| `email.bounced` |"]);
    const copyCode = container.querySelector<HTMLButtonElement>('button[aria-label="Copy value"]');
    expect(copyCode).not.toBeNull();
    await act(async () => copyCode?.click());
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
});
