// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { SendingSettings } from "./SendingSettings";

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

const snapshot = (patch: Partial<SocialSnapshot> = {}) =>
  ({
    sendingEnabled: false,
    stopped: false,
    hostOnline: true,
    ...patch,
  }) as SocialSnapshot;

function render(props: {
  snapshot: SocialSnapshot;
  hostOnline: boolean;
  request?: ReturnType<typeof vi.fn>;
}) {
  const request = props.request ?? vi.fn(async () => ({}));
  const client = { request } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(SendingSettings, {
        client,
        snapshot: props.snapshot,
        hostOnline: props.hostOnline,
        onChanged: vi.fn(),
      }),
    ),
  );
  return request;
}

it("shows the sending copy the owner approved", () => {
  render({ snapshot: snapshot(), hostOnline: true });
  expect(element.textContent).toContain(
    "Approved posts, active rules, automatic programs and autonomous AI can send.",
  );
});

const toggle = () => element.querySelector<HTMLButtonElement>('[role="switch"]')!;

it("disables the switch and says why when the Host is offline", () => {
  render({ snapshot: snapshot({ sendingEnabled: true }), hostOnline: false });
  expect(element.textContent).toContain("Connect to this computer to change sending.");
  expect(toggle().disabled).toBe(true);
});

function renderWith(props: {
  snapshot: SocialSnapshot;
  request?: ReturnType<typeof vi.fn>;
  onChanged?: () => void;
}) {
  const request = props.request ?? vi.fn(async () => ({}));
  const onChanged = props.onChanged ?? vi.fn();
  const client = { request } as unknown as SocialClient;
  act(() =>
    root.render(
      createElement(SendingSettings, {
        client,
        snapshot: props.snapshot,
        hostOnline: true,
        onChanged,
      }),
    ),
  );
  return { request, onChanged };
}

it("starts off, then turns sending on at once without asking", async () => {
  const { request, onChanged } = renderWith({ snapshot: snapshot() });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(request).not.toHaveBeenCalled();
  await act(async () => toggle().click());
  expect(request).toHaveBeenCalledExactlyOnceWith("execution.enable", {
    confirm: "ENABLE_EXTERNAL_SENDS",
  });
  expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("stops all sending and refreshes the screen", async () => {
  const { request, onChanged } = renderWith({
    snapshot: snapshot({ sendingEnabled: true }),
  });
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle().click());
  expect(request).toHaveBeenCalledExactlyOnceWith("execution.stop", {
    stopped: true,
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("shows a stopped Host as off and resumes with the same switch", async () => {
  const { request } = renderWith({
    snapshot: snapshot({ sendingEnabled: true, stopped: true }),
  });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle().click());
  expect(request).toHaveBeenCalledExactlyOnceWith("execution.stop", {
    stopped: false,
  });
});

it("lifts the stop only after sending is allowed", async () => {
  const { request } = renderWith({ snapshot: snapshot({ stopped: true }) });
  await act(async () => toggle().click());
  expect(request.mock.calls).toEqual([
    ["execution.enable", { confirm: "ENABLE_EXTERNAL_SENDS" }],
    ["execution.stop", { stopped: false }],
  ]);
});

it("shows the failure and does not refresh when the Host refuses to enable sending", async () => {
  const request = vi.fn(async () => {
    throw new Error("Sending is blocked on this computer.");
  });
  const { onChanged } = renderWith({ snapshot: snapshot(), request });
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(element.querySelector('[role="alert"]')?.textContent).toContain(
    "Sending could not be changed. Try again.",
  );
  expect(onChanged).not.toHaveBeenCalled();
});
