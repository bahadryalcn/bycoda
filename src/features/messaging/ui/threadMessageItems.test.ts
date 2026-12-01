// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { MessageTimelineItem } from "../../../shared/ui/MessageTimeline";
import type { ThreadMessage } from "../model/messagingTypes";
import {
  createThreadMessageProjection,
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
