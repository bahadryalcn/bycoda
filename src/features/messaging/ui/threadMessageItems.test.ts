// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { MessageTimelineItem } from "../../../shared/ui/MessageTimeline";
import type { ThreadMessage } from "../model/messagingTypes";
import {
  createThreadMessageProjection,
  MailReader,
  MAX_CONVERSATION_CONTROLS,
  MAX_MESSAGE_CONTROLS,
} from "./threadMessageItems";

function message(id: string, body: string, files = 0): ThreadMessage {
  return {
    id,
    threadId: "thread",
    author: "Shop",
    body,
    at: 1,
    outbound: false,
    attachments: Array.from({ length: files }, (_, index) => ({
      name: `file-${index}.pdf`,
    })),
  };
}

const open = () => {};
const links = (count: number) => "http://a ".repeat(count);

function content(node: ReactNode): HTMLElement {
  const element = document.createElement("div");
  element.innerHTML = renderToStaticMarkup(node);
  return element;
}

const linkCount = (item: MessageTimelineItem) =>
  content(item.body).querySelectorAll("button").length;

it("shows equivalent HTML and plain mail only once while keeping formatting", () => {
  const email = {
    ...message("demo", "Google OAuth demo.\r\nSent & received in Bycoda."),
    emailContent: {
      html: "<div><strong>Google OAuth demo.</strong><br>Sent &amp; received in Bycoda.</div>",
      inlineImages: [],
    },
  };
  const [item] = createThreadMessageProjection()([email], open, "en", "document");
  const element = content(item.body);
  expect(element.querySelector("strong")?.textContent).toBe("Google OAuth demo.");
  expect(element.querySelector("details")).toBeNull();
});

it("renders newsletter structure and removes sender-controlled resource URLs", () => {
  const email: ThreadMessage = {
    ...message("newsletter", "Get started <https://example.com/track>"),
    emailContent: {
      html: `<table style="background:url(https://example.com/pixel)">
        <tr><td><h2>Product news</h2><a href="https://example.com/track" ping="https://example.com/pixel">Get started</a></td></tr>
        </table><img src="https://example.com/pixel" alt="Product logo" srcset="https://example.com/pixel 1x">
        <a href="javascript:alert(1)">Unsafe destination</a><script>unsafe code</script>`,
      inlineImages: [],
    },
  };
  const [item] = createThreadMessageProjection()([email], open, "en");
  const element = content(item.body);
  expect(element.querySelector("table h2")?.textContent).toBe("Product news");
  expect(element.querySelector("table button")?.textContent).toBe("Get started");
  expect(element.querySelectorAll("img,script,[ping],[srcset],[href],table[style]")).toHaveLength(
    0,
  );
  expect(element.textContent).toContain("Product logo");
  expect(element.textContent).toContain("Unsafe destination");
  expect(element.querySelector("details")?.textContent).toContain(email.body);
});

it("sends an activated email link through the shared opener", async () => {
  const target = "https://example.com/track?id=1";
  const email: ThreadMessage = {
    ...message("newsletter", "Get started"),
    emailContent: {
      html: `<a href="${target}">Get started</a>`,
      inlineImages: [],
    },
  };
  const openLink = vi.fn();
  const [item] = createThreadMessageProjection()([email], openLink, "en");
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(item.body));
    const link = container.querySelector("button");
    expect(link?.textContent).toBe("Get started");
    await act(async () => link?.click());
    expect(openLink).toHaveBeenCalledExactlyOnceWith(target);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("limits the links of one message without losing text", () => {
  const body = links(2_000);
  const [item] = createThreadMessageProjection()([message("a", body)], open, "en");
  expect(linkCount(item)).toBe(MAX_MESSAGE_CONTROLS);
  expect(content(item.body).textContent).toBe(body);
});

it("keeps lines, code, emoji and long words in one element", () => {
  const body = `${"a\n".repeat(20_000)}${"```x```\n".repeat(2_000)}${"👍".repeat(5_000)}${"z".repeat(50_000)}`;
  const [item] = createThreadMessageProjection()([message("a", body)], open, "en");
  expect(content(item.body).querySelectorAll("*").length).toBe(2);
  expect(content(item.body).textContent).toBe(body);
});

it("names the attachments over the limit in one text", () => {
  const files = MAX_MESSAGE_CONTROLS + 20;
  const [item] = createThreadMessageProjection()([message("a", links(10), files)], open, "en");
  const nodes = item.attachments as ReactNode[];
  // The links use 10 of the controls, and the last node is the text.
  expect(nodes).toHaveLength(MAX_MESSAGE_CONTROLS - 10 + 1);
  const text = content(nodes[nodes.length - 1]).textContent;
  expect(text?.split(", ")).toHaveLength(30);
  expect(text?.endsWith(`file-${files - 1}.pdf`)).toBe(true);
});

it("shares one limit in a conversation, newest message first", () => {
  const full = MAX_CONVERSATION_CONTROLS / MAX_MESSAGE_CONTROLS;
  const messages = Array.from({ length: full + 2 }, (_, index) =>
    message(`m${index}`, links(MAX_MESSAGE_CONTROLS)),
  );
  const project = createThreadMessageProjection();
  const items = project(messages, open, "en");
  expect(items.map((item) => item.id)).toEqual(messages.map(({ id }) => id));
  expect(items.map(linkCount)).toEqual([
    0,
    0,
    ...Array.from({ length: full }, () => MAX_MESSAGE_CONTROLS),
  ]);
  expect(content(items[0].body).textContent).toBe(messages[0].body);
  expect(project(messages, open, "en")).toEqual(items);

  // A new message takes its share from the oldest one that still had links.
  const next = project([...messages, message("new", links(1))], open, "en");
  expect(linkCount(next[2])).toBe(MAX_MESSAGE_CONTROLS - 1);
  expect(next[3]).toBe(items[3]);
});

it("keeps an ordinary message's item when its limit changes", () => {
  const ordinary = message("ordinary", links(3), 2);
  const project = createThreadMessageProjection();
  const [before] = project([ordinary], open, "en");
  const crowd = Array.from({ length: 10 }, (_, index) => message(`m${index}`, links(490)));
  expect(project([ordinary, ...crowd], open, "en")[0]).toBe(before);
});

it("lists an email's files with their sizes and names the rest in one line", () => {
  const files = MAX_MESSAGE_CONTROLS + 3;
  const email = { ...message("a", "Hello", files), authorAddress: "shop@example.com" };
  email.attachments[0] = { name: "invoice.pdf", size: 2048 };
  const [item] = createThreadMessageProjection()([email], open, "en", "document");
  expect(item.address).toBe("shop@example.com");
  const element = content(item.attachments);
  expect(element.querySelector("section")?.getAttribute("aria-label")).toBe("Attachments");
  expect(element.querySelectorAll("li")).toHaveLength(MAX_MESSAGE_CONTROLS);
  expect(element.querySelector("li")?.textContent).toContain("invoice.pdf");
  expect(element.querySelector("li")?.textContent).toMatch(/2/);
  expect(element.lastElementChild?.textContent?.split(", ")).toHaveLength(3);
  // A message without files renders no attachment area in either layout.
  const [plain] = createThreadMessageProjection()([message("b", "Hi")], open, "en", "document");
  expect(plain.attachments).toBeUndefined();
});

it("rebuilds items when the layout changes", () => {
  const project = createThreadMessageProjection();
  const [timeline] = project([message("a", "Hi", 1)], open, "en");
  const [document] = project([message("a", "Hi", 1)], open, "en", "document");
  expect(document).not.toBe(timeline);
  expect(Array.isArray(timeline.attachments)).toBe(true);
  expect(Array.isArray(document.attachments)).toBe(false);
});

it("reads an email thread as sender cards with address, time and body", () => {
  const own = { ...message("b", "Thanks"), outbound: true, author: "Ada" };
  const items = createThreadMessageProjection()(
    [{ ...message("a", "Order shipped"), authorAddress: "shop@example.com" }, own],
    open,
    "en",
    "document",
  );
  const element = content(createElement(MailReader, { label: "Messages", items }));
  const list = element.querySelector("ol");
  expect(list?.getAttribute("aria-label")).toBe("Messages");
  const articles = element.querySelectorAll("article");
  expect(articles).toHaveLength(2);
  expect(articles[0].getAttribute("aria-label")).toBe("Shop");
  expect(articles[0].querySelector("header")?.textContent).toContain("shop@example.com");
  expect(articles[0].querySelector("time")).not.toBeNull();
  expect(articles[0].textContent).toContain("Order shipped");
  expect(articles[1].getAttribute("aria-label")).toBe("You");
});
