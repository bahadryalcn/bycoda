// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PermissionEntry } from "../../../platform/tauri/systemPermissions";

const state = vi.hoisted(() => ({
  failed: false,
  entry: {
    id: "microphone",
    state: "granted",
    canRequest: false,
    canOpenSettings: false,
  } as PermissionEntry,
  refresh: vi.fn(async () => {}),
  request: vi.fn(async (_id: string): Promise<PermissionEntry> => state.entry),
  restart: vi.fn(async () => {}),
  settings: vi.fn(async (_id: string) => {}),
}));
vi.mock("../../../platform/tauri/privacySettings", () => ({ openPrivacySettings: state.settings }));
vi.mock("../hooks/usePermissionStatus", () => ({
  usePermissionStatus: () => ({
    report: { platform: "macos" },
    entries: [state.entry],
    loading: false,
    failed: state.failed,
    refresh: state.refresh,
  }),
}));
vi.mock("../../../platform/tauri/systemPermissions", () => ({
  requestSystemPermission: (id: string) => state.request(id),
  restartToApplyPermission: () => state.restart(),
}));
vi.mock("./PermissionSetupDialog", () => ({
  PermissionSetupDialog: () => createElement("div", { "data-testid": "setup-dialog" }),
}));
import { PermissionRow } from "./PermissionRow";

let root: Root | undefined;
let element: HTMLDivElement | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  element?.remove();
  state.request.mockReset();
  state.failed = false;
  state.refresh.mockClear();
  state.settings.mockClear();
  vi.unstubAllGlobals();
});

async function render(id: PermissionEntry["id"] = "microphone", accessActions = false) {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () => root!.render(createElement(PermissionRow, { id, accessActions })));
  return element;
}
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);

it("leaves a shared read failure to the page but keeps embedded recovery", async () => {
  state.failed = true;
  state.entry = { id: "camera", state: "unknown", canRequest: false, canOpenSettings: false };
  const pageRow = renderToStaticMarkup(
    createElement(PermissionRow, { id: "camera", accessActions: true, recheck: false }),
  );
  expect(pageRow).toContain('data-setting-id="permission-camera"');
  expect(pageRow).not.toContain("Status unavailable");
  expect(pageRow).not.toContain("Check again");
  const host = await render("camera");
  expect(host.textContent).toContain("Status unavailable");
  await act(async () => button(host, "Check again")!.click());
  expect(state.refresh).toHaveBeenCalledOnce();
});

it("interpolates permission consumers and helper state using supported locale slots", () => {
  state.entry = { id: "microphone", state: "granted", canRequest: false, canOpenSettings: false };
  const html = renderToStaticMarkup(
    createElement(PermissionRow, { id: "microphone", helperState: "denied" }),
  );
  expect(html).toContain("Used by: Dictation, voice and wake word");
  expect(html).toContain("Helper:");
  expect(html).not.toMatch(/\{(?:features|state|p0)\}/);
});

it.each([
  ["granted", "Revoke access"],
  ["denied", "Give access"],
] as const)(
  "opens the OS pane for %s without assuming the switch changed",
  async (value, label) => {
    state.entry = { id: "camera", state: value, canRequest: false, canOpenSettings: true };
    const host = await render("camera", true);
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("[data-variant=label]")).toBeNull();
    expect(state.settings).not.toHaveBeenCalled();
    await act(async () => button(host, label)!.click());
    expect(state.settings).toHaveBeenCalledExactlyOnceWith("camera");
    expect(state.refresh).toHaveBeenCalledOnce();
    expect(button(host, label)).toBeDefined();
    expect(state.request).not.toHaveBeenCalled();
  },
);

it("keeps revoke available when the system pane fails to open", async () => {
  state.entry = { id: "camera", state: "granted", canRequest: false, canOpenSettings: true };
  state.settings.mockRejectedValueOnce(new Error("unavailable"));
  const host = await render("camera", true);
  await act(async () => button(host, "Revoke access")!.click());
  expect(host.textContent).toContain("Could not open system settings.");
  await act(async () => button(host, "Revoke access")!.click());
  expect(host.textContent).not.toContain("Could not open system settings.");
});

it("requests directly when supported on the Permissions page", async () => {
  state.entry = {
    id: "microphone",
    state: "not-determined",
    canRequest: true,
    canOpenSettings: true,
  };
  state.request.mockResolvedValueOnce({ ...state.entry, state: "granted" });
  const host = await render("microphone", true);
  await act(async () => button(host, "Give access")!.click());
  expect(state.request).toHaveBeenCalledExactlyOnceWith("microphone");
  expect(state.settings).not.toHaveBeenCalled();
});

it("shows only the badge once access is ready", async () => {
  state.entry = { id: "microphone", state: "granted", canRequest: false, canOpenSettings: true };
  const host = await render();
  expect(host.querySelectorAll('button:not([aria-label="Help"])')).toHaveLength(0);
  expect(host.textContent).toContain("Allowed");
  const badge = host.querySelector<HTMLElement>("[data-variant='label']");
  expect(badge?.dataset.size).toBe("sm");
  expect(badge?.dataset.tone).toBe("success");
});

it("shows the OS prompt in place and skips the guide when access is granted", async () => {
  state.entry = {
    id: "microphone",
    state: "not-determined",
    canRequest: true,
    canOpenSettings: true,
  };
  state.request.mockResolvedValueOnce({ ...state.entry, state: "granted", canRequest: false });
  const host = await render();
  await act(async () => button(host, "Allow")!.click());
  expect(state.request).toHaveBeenCalledExactlyOnceWith("microphone");
  expect(host.querySelector("[data-testid=setup-dialog]")).toBeNull();
  expect(state.refresh).toHaveBeenCalled();
});

it("opens the guide when the prompt leaves access missing", async () => {
  state.entry = {
    id: "microphone",
    state: "not-determined",
    canRequest: true,
    canOpenSettings: true,
  };
  state.request.mockResolvedValueOnce({ ...state.entry, state: "denied", canRequest: false });
  const host = await render();
  await act(async () => button(host, "Allow")!.click());
  expect(host.querySelector("[data-testid=setup-dialog]")).not.toBeNull();
});

it("opens the guide from Review access without prompting", async () => {
  state.entry = { id: "microphone", state: "denied", canRequest: false, canOpenSettings: true };
  const host = await render();
  await act(async () => button(host, "Review access")!.click());
  expect(state.request).not.toHaveBeenCalled();
  expect(host.querySelector("[data-testid=setup-dialog]")).not.toBeNull();
});

it.each([
  ["granted", "Allowed", undefined],
  ["denied", "Not allowed", "Review access"],
  ["unknown", "Status unavailable", "Review access"],
  ["not-determined", "Not requested", "Allow"],
] as const)("shows the %s notification status beside its action", async (value, label, action) => {
  state.entry = {
    id: "notifications",
    state: value,
    canRequest: value === "not-determined",
    canOpenSettings: true,
  };
  const host = await render("notifications");
  expect(host.textContent).toContain(label);
  expect([...host.querySelectorAll("button")].map((control) => control.textContent)).toEqual(
    action ? [action] : [],
  );
});

it.each(["accessibility", "screen-recording"] as const)(
  "takes %s to the dialog without opening a competing OS prompt",
  async (id) => {
    state.entry = { id, state: "not-determined", canRequest: true, canOpenSettings: true };
    const host = await render(id);
    await act(async () => button(host, "Review access")!.click());
    expect(state.request).not.toHaveBeenCalled();
    expect(host.querySelector("[data-testid=setup-dialog]")).not.toBeNull();
  },
);

it("offers a restart instead of the guide when the OS switch waits for one", async () => {
  state.entry = {
    id: "screen-recording",
    state: "denied",
    canRequest: false,
    canOpenSettings: true,
    detail: "restart-required",
  };
  const host = await render();
  expect(host.textContent).toContain("Restart to apply");
  expect(button(host, "Review access")).toBeUndefined();
  await act(async () => button(host, "Restart now")!.click());
  expect(state.restart).toHaveBeenCalledOnce();
});
