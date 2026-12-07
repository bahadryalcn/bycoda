// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AssistantJob } from "../../../../shared/model/host-contracts/assistant";
import { JobOwnerEditDialog } from "./JobOwnerEditDialog";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

const job = {
  id: "job-1",
  version: 3,
  kind: "project",
  status: "done",
  priority: "normal",
  projectId: "project-1",
} as unknown as AssistantJob;

async function render(request: () => Promise<unknown>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(JobOwnerEditDialog, {
        job,
        mode: "priority",
        environmentId: "env",
        request: request as never,
        current: () => true,
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    ),
  );
  const submit = () =>
    act(async () => {
      document.querySelector<HTMLFormElement>("form")!.requestSubmit();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { root, submit };
}

it("keeps the form editable after the Host refuses the request", async () => {
  const request = vi.fn(async () => {
    throw new Error("Host rejected request: A finished job cannot change scheduling priority.");
  });
  const { root, submit } = await render(request);
  await submit();
  expect(document.body.textContent).toContain("A finished job cannot change scheduling priority.");
  expect(document.body.textContent).not.toContain("Check status");
  await submit();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({ op: "jobs.priority", expectedVersion: 3 }),
    "env",
  );
  await act(async () => root.unmount());
  // The released draft reaches storage, so a reopened dialog is not locked either.
  expect(localStorage.getItem("bycoda.assistant.job-edit:env:job-1:priority") ?? "").not.toContain(
    "intent",
  );
});

it("keeps an uncertain request for a status check", async () => {
  const { root, submit } = await render(async () => {
    throw new Error("Connection lost. The operation outcome is unknown.");
  });
  await submit();
  expect(document.body.textContent).toContain("Check status");
  await act(async () => root.unmount());
});
