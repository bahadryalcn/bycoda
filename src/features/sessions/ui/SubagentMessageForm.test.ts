// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentMessageForm, type SubagentRelay } from "./SubagentMessageForm";
import { SubagentChatComposer } from "./SubagentMessageForm";
import { newSession, type Attachment } from "../model/session";
import { openErrorDetails } from "./errorDetails.fixture";

const ownerComposer = vi.hoisted(() => ({ props: undefined as unknown }));
vi.mock("./Composer", () => ({
  Composer: (props: unknown) => {
    ownerComposer.props = props;
    return null;
  },
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function relay(overrides: Partial<SubagentRelay> = {}): SubagentRelay {
  return {
    draft: "Check the tests",
    setDraft: vi.fn(),
    send: vi.fn(),
    check: vi.fn(),
    discard: vi.fn(),
    ...overrides,
  };
}

function render(props: SubagentRelay) {
  act(() => root.render(createElement(SubagentMessageForm, { name: "Reviewer", relay: props })));
  return container;
}

function buttonLabels() {
  return [...container.querySelectorAll("button")].map((button) => button.textContent?.trim());
}

it("names the message box after the agent and sends through the main agent", () => {
  const send = vi.fn();
  render(relay({ send }));
  expect(container.textContent).toContain("Message for Reviewer");
  expect(buttonLabels()).toContain("Relay via main agent");
  expect(buttonLabels()).not.toContain("Send");
  act(() =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })),
  );
  expect(send).toHaveBeenCalledOnce();
});

const relayButton = () =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === "Relay via main agent")!;

it("reports that the request was added, never that it was delivered", () => {
  render(relay({ draft: "", status: "queued" }));
  expect(container.textContent).toContain(
    "Request added to the main conversation. Delivery is not yet confirmed.",
  );
  render(relay({ draft: "", status: "held" }));
  expect(container.textContent).toContain("paused queue. Delivery is not yet confirmed.");
  // Another window may have sent it, so this one only says where to look.
  render(relay({ draft: "", status: "settledElsewhere" }));
  expect(container.textContent).toContain("Another window already settled this message");
});

it("says that the main agent passes the message on and that delivery is not certain", () => {
  const note = "The main agent passes this message on. Delivery cannot be guaranteed.";
  render(relay());
  expect(container.textContent).toContain(note);
  // Nothing can be sent here, so the reason is enough.
  render(relay({ blockedReason: "A workflow's subagents cannot take messages." }));
  expect(container.textContent).not.toContain(note);
});

it("keeps the text after a refusal and says why", () => {
  render(relay({ status: "refused", reason: "This subagent changed." }));
  expect(container.textContent).toContain("The message was not added.");
  expect(openErrorDetails(container)).toContain("This subagent changed.");
  expect(container.querySelector("textarea")!.readOnly).toBe(false);
  expect(relayButton().getAttribute("aria-disabled")).not.toBe("true");
});

it("offers only a check or a discard for a message that may have been added", () => {
  const props = relay({ status: "unknown", reason: "Connection lost" });
  render(props);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
  expect(container.querySelector("textarea")!.readOnly).toBe(true);
  expect(relayButton().getAttribute("aria-disabled")).toBe("true");
  act(() => button("Check again").click());
  act(() => button("Discard text").click());
  expect(props.check).toHaveBeenCalledOnce();
  expect(props.discard).toHaveBeenCalledOnce();
  expect(props.send).not.toHaveBeenCalled();
});

it("cannot send while sending, without text or while messaging is off", () => {
  render(relay({ status: "sending" }));
  expect(container.textContent).toContain("Sending…");
  expect(relayButton().getAttribute("aria-disabled")).toBe("true");
  render(relay({ draft: "   " }));
  expect(relayButton().getAttribute("aria-disabled")).toBe("true");
  render(relay({ blockedReason: "This provider cannot pass messages on to its subagents." }));
  expect(container.textContent).toContain("This provider cannot pass messages on");
  const message = container.querySelector("textarea")!;
  expect(message.disabled).toBe(true);
  const describedBy = message.getAttribute("aria-describedby") ?? "";
  expect(describedBy).not.toBe("");
  expect(document.getElementById(describedBy)?.textContent).toContain(
    "This provider cannot pass messages on to its subagents.",
  );
  expect(relayButton().disabled).toBe(true);
  expect(relayButton().getAttribute("aria-disabled")).toBe("true");
  expect(relayButton().hasAttribute("data-tooltip-owner")).toBe(false);
});

it("announces the Ctrl/Cmd+Enter send shortcut on the message box", () => {
  render(relay());
  const message = container.querySelector("textarea")!;
  expect(message.getAttribute("aria-keyshortcuts")).toBe("Control+Enter Meta+Enter");
});

it("shows the shared Mod+Enter hint on the send button", () => {
  render(relay());
  expect(relayButton().hasAttribute("data-tooltip-owner")).toBe(true);
});

it("leaves Enter to insert a newline; Ctrl/Cmd+Enter sends only outside IME composition", () => {
  const send = vi.fn();
  const setDraft = vi.fn();
  render(relay({ send, setDraft }));
  const message = container.querySelector("textarea")!;

  act(() => {
    message.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(send).not.toHaveBeenCalled();

  act(() => {
    message.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(send).toHaveBeenCalledOnce();

  act(() => {
    message.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(send).toHaveBeenCalledOnce();
  expect(setDraft).not.toHaveBeenCalled();
});

it("uses the normal composer and keeps direct Steer, Queue and attachments on the child", () => {
  const session = { ...newSession("codex", "/project"), id: "child", busy: true };
  const onSubmit = vi.fn(() => true);
  act(() =>
    root.render(
      createElement(SubagentChatComposer, {
        name: "Reviewer",
        session,
        visible: true,
        remoteSession: true,
        remoteFeatures: { attachments: true, plan: false, draft: false, steer: true },
        onSubmit,
      }),
    ),
  );
  const props = ownerComposer.props as import("react").ComponentProps<
    typeof import("./Composer").Composer
  >;
  expect(props).toMatchObject({
    sessionId: "child",
    enabled: true,
    busy: true,
    hideIdentityControls: true,
    remoteFeatures: { attachments: true, steer: true },
  });
  expect(props.compact).not.toBe(true);
  const attachments: Attachment[] = [
    {
      id: "image",
      name: "proof.png",
      kind: "image",
      mimeType: "image/png",
      size: 16,
      path: "/project/proof.png",
    },
  ];
  props.onSubmit("$review", attachments, { followUpBehavior: "steer" });
  props.onSubmit("When done", attachments, { followUpBehavior: "queue" });
  expect(onSubmit.mock.calls).toEqual([
    ["$review", attachments, { followUpBehavior: "steer" }],
    ["When done", attachments, { followUpBehavior: "queue" }],
  ]);
});

it("does not say that an unsent message may have been added, but keeps it locked", () => {
  render(relay({ status: "unknown", reason: "Rows cannot be read", unsent: "Disk is full" }));
  expect(container.textContent).toContain("The message was not added.");
  expect(container.textContent).not.toContain("may have been added");
  expect(container.querySelector("textarea")!.readOnly).toBe(true);
  expect(relayButton().getAttribute("aria-disabled")).toBe("true");
});
