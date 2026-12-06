// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RemoveMachineDialog } from "./RemoveMachineDialog";
import { LOCAL_SYNC_MACHINE_NAME } from "../model/localSync";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("says this computer's link is created again at once, not that syncing stops", async () => {
  await act(async () =>
    root.render(
      createElement(RemoveMachineDialog, {
        machine: {
          id: "local",
          name: LOCAL_SYNC_MACHINE_NAME,
          endpoint: "http://127.0.0.1:7000",
          environmentId: "local-env",
        },
        mode: "local",
        revoking: false,
        error: "",
        onModeChange: () => undefined,
        onCancel: () => undefined,
        onConfirm: () => undefined,
      }),
    ),
  );
  const text = document.body.textContent ?? "";
  expect(text).toContain("is removed and created again right away");
  expect(text).not.toContain("stops syncing");
});
