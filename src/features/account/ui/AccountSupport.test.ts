// @vitest-environment happy-dom
import { AccountApiError } from "@bycoda/account-contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSupport, GuestSupport } from "./AccountSupport";
import { supportDraft } from "../model/supportDraft";

const mocks = vi.hoisted(() => ({
  createSupportTicket: vi.fn(),
  openExternal: vi.fn(async (_url: string) => undefined),
}));
vi.mock("../../../shared/lib/productIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../shared/lib/productIdentity")>();
  return {
    PRODUCT_IDENTITY: {
      ...actual.PRODUCT_IDENTITY,
      repositoryUrl: "https://github.com/example/bycoda",
    },
  };
});
vi.mock("../../../platform/tauri/openExternal", () => ({ openExternal: mocks.openExternal }));
vi.mock("../model/accountApi", () => ({
  accountApi: () => ({ createSupportTicket: mocks.createSupportTicket }),
  reportAccountFailure: vi.fn(async () => undefined),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let container: HTMLDivElement;

const button = (name: string) =>
  [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === name)!;
async function click(element: Element) {
  await act(async () => (element as HTMLElement).click());
}
function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!;
  act(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const subject = () => container.querySelector("input") as HTMLInputElement;
const message = () => container.querySelector("textarea") as HTMLTextAreaElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.clearAllMocks();
  supportDraft.reset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("support tab", () => {
  it("says nothing is attached and not to paste secrets", async () => {
    await act(async () => root.render(createElement(AccountSupport)));
    expect(container.textContent).toContain("Nothing from your sessions, code, logs or paths");
    expect(container.textContent).toContain("Do not paste passwords, tokens");
  });

  it("keeps Send unavailable until a subject and a message are filled, without calling the API", async () => {
    await act(async () => root.render(createElement(AccountSupport)));
    const send = button("Send to support");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await click(send);
    expect(mocks.createSupportTicket).not.toHaveBeenCalled();
    type(subject(), "Sync stuck");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    type(message(), "It never finishes.");
    expect(send.getAttribute("aria-disabled")).toBeNull();
  });

  it("sends the ticket, shows the reference and clears the form", async () => {
    mocks.createSupportTicket.mockResolvedValue({
      id: "tkt_42",
      createdAt: "2026-11-08T10:00:00Z",
    });
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "Sync stuck");
    type(message(), "It never finishes.");
    await click(button("Send to support"));
    expect(mocks.createSupportTicket).toHaveBeenCalledWith({
      body: { subject: "Sync stuck", body: "It never finishes.", category: "bug" },
    });
    expect(container.textContent).toContain("Reference: tkt_42");
    expect(subject().value).toBe("");
  });

  it("keeps the draft after a rate limit and after another failure", async () => {
    mocks.createSupportTicket.mockRejectedValueOnce(
      new AccountApiError(429, "rate_limited", "slow", "req_1"),
    );
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "Sync stuck");
    type(message(), "It never finishes.");
    await click(button("Send to support"));
    expect(container.textContent).toContain("Too many requests");
    expect(subject().value).toBe("Sync stuck");
    expect(message().value).toBe("It never finishes.");

    mocks.createSupportTicket.mockRejectedValueOnce(new TypeError("network"));
    await click(button("Send to support"));
    expect(container.textContent).toContain("Your message is kept");
    expect(message().value).toBe("It never finishes.");
  });

  it("keeps newer unsent edits when an earlier ticket succeeds", async () => {
    let complete!: (receipt: { id: string; createdAt: string }) => void;
    mocks.createSupportTicket.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "Original issue");
    type(message(), "Original message");
    await click(button("Send to support"));
    expect(subject().disabled).toBe(false);
    expect(message().disabled).toBe(false);
    type(subject(), "New unsent issue");
    type(message(), "New unsent message");
    await act(async () => complete({ id: "earlier-ticket", createdAt: "2026-11-13T10:00:00Z" }));
    expect(mocks.createSupportTicket).toHaveBeenCalledWith({
      body: { subject: "Original issue", body: "Original message", category: "bug" },
    });
    expect(subject().value).toBe("New unsent issue");
    expect(message().value).toBe("New unsent message");
    expect(container.textContent).toContain("Reference: earlier-ticket");
  });

  it("keeps the draft and the outcome of a send that fails after the form is closed", async () => {
    let fail!: (error: Error) => void;
    mocks.createSupportTicket.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject)),
    );
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "Sync stuck");
    type(message(), "It never finishes.");
    await click(button("Send to support"));
    await act(async () => root.render(null));
    await act(async () => fail(new TypeError("network")));
    await act(async () => root.render(createElement(AccountSupport)));
    expect(subject().value).toBe("Sync stuck");
    expect(message().value).toBe("It never finishes.");
    expect(container.textContent).toContain("Your message is kept");
    expect(mocks.createSupportTicket).toHaveBeenCalledTimes(1);
  });

  it("drops a stale field error once the user fixes that field", async () => {
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "s".repeat(201));
    type(message(), "m".repeat(5001));
    await click(button("Send to support"));
    expect(container.textContent).toContain("Use at most 200 characters.");
    type(subject(), "Sync stuck");
    // The field is valid at once; its message leaves through an exit animation.
    expect(subject().getAttribute("aria-invalid")).toBeNull();
    expect(message().getAttribute("aria-invalid")).toBe("true");
    await vi.waitFor(() => expect(container.textContent).not.toContain("Use at most 200"));
    expect(container.textContent).toContain("Use at most 5000 characters.");
  });

  it("clears a stale failure banner when the user edits the draft", async () => {
    mocks.createSupportTicket.mockRejectedValueOnce(
      new AccountApiError(429, "rate_limited", "slow", "req_2"),
    );
    await act(async () => root.render(createElement(AccountSupport)));
    type(subject(), "Sync stuck");
    type(message(), "It never finishes.");
    await click(button("Send to support"));
    expect(container.textContent).toContain("Too many requests");
    type(message(), "It never finishes, again.");
    expect(container.textContent).not.toContain("Too many requests");
    expect(message().value).toBe("It never finishes, again.");
  });
});

describe("guest support", () => {
  it("offers only the e-mail link", async () => {
    await act(async () => root.render(createElement(GuestSupport)));
    expect(container.querySelector("input, textarea")).toBeNull();
    await click(button("Contact by e-mail"));
    expect(mocks.openExternal).toHaveBeenCalledWith("mailto:info@bycoda.codes");
  });

  it("opens the project repository from the Support section", async () => {
    await act(async () => root.render(createElement(GuestSupport)));
    await click(button("View on GitHub"));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://github.com/example/bycoda");
  });
});
