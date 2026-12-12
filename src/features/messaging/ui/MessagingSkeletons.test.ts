// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageThreadListSkeleton, ThreadMessagesSkeleton } from "./MessagingSkeletons";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return { container, unmount: () => act(() => root.unmount()) };
}

it("sketches a mail thread as reader cards and a chat as start and end bubbles", () => {
  const mail = render(createElement(ThreadMessagesSkeleton, { mail: true, label: "Loading" }));
  expect(mail.container.querySelectorAll("[data-surface-frame='card']")).toHaveLength(2);
  expect(mail.container.querySelector(".max-w-4xl")).not.toBeNull();
  expect(mail.container.querySelector(".items-end")).toBeNull();
  mail.unmount();

  const chat = render(createElement(ThreadMessagesSkeleton, { mail: false, label: "Loading" }));
  expect(chat.container.querySelector("[data-surface-frame='card']")).toBeNull();
  expect(chat.container.querySelectorAll(".items-end").length).toBeGreaterThan(0);
  expect(chat.container.querySelectorAll(".items-start").length).toBeGreaterThan(0);
  chat.unmount();
});

it("indents mail list rows under the unread column and gives chat rows a provider mark", () => {
  const mail = render(createElement(MessageThreadListSkeleton, { mail: true, label: "Loading" }));
  const chat = render(createElement(MessageThreadListSkeleton, { mail: false, label: "Loading" }));
  expect(mail.container.querySelectorAll(".ps-3\\.5")).toHaveLength(8);
  expect(mail.container.querySelector("[data-shape='square']")).toBeNull();
  expect(chat.container.querySelectorAll("[data-shape='square']")).toHaveLength(8);
  mail.unmount();
  chat.unmount();
});
