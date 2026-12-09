// @vitest-environment jsdom
// The owner answers an OAuth connection request by typing the browser's match code.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ remote: vi.fn() }));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: mock.remote }));
import { setNativePollingWindow } from "../../../shared/lib/foregroundPolling";
import { ExternalMcpConsents } from "./ExternalMcpConsents";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setNativePollingWindow(undefined);
  mock.remote.mockReset();
});

const machine = {
  id: "synthetic-host",
  endpoint: "http://127.0.0.1:1",
  environmentId: "synthetic",
  name: "Fixture",
} as never;
const consent = {
  id: "consent-1",
  clientName: "<b>Spoofed</b> client",
  redirectHost: "127.0.0.1:53682",
  resource: "/mcp",
  scopes: ["conversation:read", "conversation:write"],
  createdAt: 1,
  expiresAt: Date.now() + 120_000,
  attemptsLeft: 3,
};

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("sends the normalized code with narrowed scopes and reports a mismatch without closing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  setNativePollingWindow({ shown: true, focused: true });
  const decisions: Record<string, unknown>[] = [];
  let pending = [consent];
  mock.remote.mockImplementation(async (_id, method, params) => {
    if (method === "mcp.oauth.consents.list") return { consents: pending };
    if (method === "mcp.oauth.consents.decide") {
      decisions.push(params);
      if (decisions.length === 1) return { status: "mismatch", attemptsLeft: 2 };
      pending = [];
      return { status: "approved" };
    }
    throw new Error("Unexpected RPC: " + method);
  });
  const onDecided = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(ExternalMcpConsents, {
          machine,
          projects: [{ id: "p", name: "Fixture", cwd: "/fixture" }] as never,
          cwd: "/fixture",
          onDecided,
        }),
      ),
    );
    const text = container.textContent ?? "";
    // Client text is untrusted: shown as text, never as markup, and marked unverified.
    expect(text).toContain("<b>Spoofed</b> client");
    expect(container.querySelector("b")).toBeNull();
    expect(text).toContain("Unverified");
    expect(text).toContain("Returns to 127.0.0.1:53682");
    const code = [...container.querySelectorAll<HTMLInputElement>("input")].find(
      (input) =>
        input.getAttribute("autocomplete") === "off" &&
        input.type === "text" &&
        input.maxLength === 8,
    )!;
    const approve = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Approve",
      )!;
    // A missing code never reaches the Host.
    await act(async () => approve().click());
    expect(decisions).toHaveLength(0);
    expect(container.textContent).toContain("Enter the match code.");
    await act(async () => type(code, "abc-234"));
    await act(async () => approve().click());
    expect(decisions[0]).toEqual({
      id: "consent-1",
      approve: true,
      code: "ABC234",
      projectId: "p",
      scopes: ["conversation:read", "conversation:write"],
      expiresInDays: 30,
    });
    expect(container.textContent).toContain("The code does not match. 2 attempts left.");
    expect(code.value).toBe("");
    expect(onDecided).not.toHaveBeenCalled();
    const write = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.closest("label")?.textContent?.includes("Conversation: Write"),
    )!;
    await act(async () => write.click());
    await act(async () => type(code, "XYZ789"));
    await act(async () => approve().click());
    expect(decisions[1]).toMatchObject({ code: "XYZ789", scopes: ["conversation:read"] });
    expect(onDecided).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("Spoofed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
