// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiPlan } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { ContentEditorAi, type ContentEditorAiProps } from "./ContentEditorAi";

let element: HTMLDivElement;
let root: Root;

const plan = (text: string): AiPlan => ({
  planId: "p1",
  steps: [
    {
      id: "s1",
      action: "campaigns.create",
      input: { name: "Idea", variants: [{ text }] },
      summary: "",
      needsApproval: true,
    },
  ],
});

const request = vi.fn(async (_action: string, _input?: unknown): Promise<AiPlan> =>
  plan("Fresh idea"),
);
const onUse = vi.fn();
const onClose = vi.fn();

function render(patch: Partial<ContentEditorAiProps> = {}) {
  act(() =>
    root.render(
      createElement(ContentEditorAi, {
        client: { request } as unknown as SocialClient,
        projectId: "p1",
        anchor: { current: element },
        open: true,
        onClose,
        onUse,
        ...patch,
      }),
    ),
  );
}

const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);

function field(label: string): HTMLTextAreaElement {
  const found = [...document.body.querySelectorAll("label")].find((item) =>
    item.textContent?.trim().startsWith(label),
  );
  return document.getElementById(found!.htmlFor) as HTMLTextAreaElement;
}

function type(input: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const describePost = (instruction = "A launch post") =>
  type(field("What should the post say?"), instruction);

async function ask() {
  act(() => button("Write with AI")!.click());
  await flush();
}

beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  request.mockClear();
  request.mockImplementation(async () => plan("Fresh idea"));
  onUse.mockClear();
  onClose.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

describe("Ask AI gate", () => {
  it("needs a description, and no account", () => {
    render();
    expect(button("Write with AI")?.disabled).toBe(true);
    type(field("What should the post say?"), "   ");
    expect(button("Write with AI")?.disabled).toBe(true);
    describePost();
    expect(button("Write with AI")?.disabled).toBe(false);
  });

  it("explains why asking is closed, and never sends a request", () => {
    render({ blocked: "AI is stopped on this computer." });
    describePost();
    expect(button("Write with AI")?.disabled).toBe(true);
    expect(text()).toContain("AI is stopped on this computer.");
    act(() => button("Write with AI")?.click());
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Ask AI result", () => {
  it("asks the Host for a plan and shows the text without using it", async () => {
    render();
    describePost("  A launch post  ");
    await ask();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("ai.command", { text: "A launch post", projectId: "p1" });
    expect(text()).toContain("Fresh idea");
    expect(onUse).not.toHaveBeenCalled();
  });

  it("hands the suggestion to the editor only when the owner accepts it", async () => {
    render();
    describePost();
    await ask();
    act(() => button("Use this text")!.click());
    expect(onUse).toHaveBeenCalledTimes(1);
    expect(onUse).toHaveBeenCalledWith({ text: "Fresh idea", name: "Idea" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps a running request and its answer while the popover is closed", async () => {
    render();
    describePost();
    act(() => button("Write with AI")!.click());
    render({ open: false });
    expect(button("Write with AI")).toBeUndefined();
    await flush();
    render();
    expect(text()).toContain("Fresh idea");
    expect(field("What should the post say?").value).toBe("A launch post");
  });

  it("drops a discarded suggestion without touching the post", async () => {
    render();
    describePost();
    await ask();
    act(() => button("Discard")!.click());
    expect(onUse).not.toHaveBeenCalled();
    expect(text()).not.toContain("Fresh idea");
    expect(field("What should the post say?").value).toBe("A launch post");
  });

  it("runs one request even when the button is pressed twice", async () => {
    render();
    describePost();
    act(() => {
      button("Write with AI")!.click();
      button("Write with AI")!.click();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("says so when the plan has no post", async () => {
    request.mockImplementation(async () => ({ planId: "p", steps: [] }));
    render();
    describePost();
    await ask();
    expect(text()).toContain("AI did not return a post. Write it yourself or try again.");
    expect(onUse).not.toHaveBeenCalled();
  });

  it("shows the Host error and leaves any earlier suggestion cleared", async () => {
    render();
    describePost();
    await ask();
    expect(text()).toContain("Fresh idea");
    request.mockImplementation(async () => {
      throw new Error("The AI agent is not ready.");
    });
    await ask();
    expect(text()).toContain("AI could not write the post.");
    act(() =>
      document.body
        .querySelector<HTMLButtonElement>('[role="alert"] button[aria-haspopup="dialog"]')
        ?.click(),
    );
    expect(document.querySelector('[aria-label="Error details"]')?.textContent).toBe(
      "The AI agent is not ready.",
    );
    expect(text()).not.toContain("Fresh idea");
    expect(onUse).not.toHaveBeenCalled();
  });
});
