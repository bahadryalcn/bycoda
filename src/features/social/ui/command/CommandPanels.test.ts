// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WaitingForYou } from "./WaitingForYou";

let element: HTMLDivElement, root: Root;

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it("keeps the owner queue section and renders the browser checks inside it", () => {
  act(() =>
    root.render(
      createElement(
        WaitingForYou,
        { approvalCount: 0 },
        createElement("p", { id: "browser-checks" }, "Sign in to continue."),
      ),
    ),
  );
  const section = element.querySelector('section[aria-label="Waiting for you"]');
  expect(section?.querySelector("h3")?.textContent).toBe("Waiting for you");
  expect(section?.querySelector("#browser-checks")?.textContent).toBe("Sign in to continue.");
  expect(section?.querySelector(".command-muted")).toBeNull();
});

it("states the waiting count once, on the Waiting for you badge", () => {
  act(() => root.render(createElement(WaitingForYou, { approvalCount: 2 }, null)));
  expect(element.querySelector('[aria-label="2 waiting for you"]')?.textContent).toBe("2");
  expect(element.textContent).not.toContain("wait for your approval");
});

it("adds approvals and browser checks into one count badge", () => {
  act(() => root.render(createElement(WaitingForYou, { approvalCount: 2, humanCount: 1 }, null)));
  expect(element.querySelector("section h3 + *")?.textContent).toBe("3");
});
