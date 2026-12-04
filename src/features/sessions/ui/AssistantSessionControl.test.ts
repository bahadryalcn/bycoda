// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
}));

vi.mock("../../assistant/model/assistantClient", () => ({
  useAssistantSnapshot: (selector: (s: { environmentId: string | null }) => unknown) =>
    selector({ environmentId: "env-1" }),
}));

vi.mock("../../assistant/model/assistantSessionDetach", async (importActual) => {
  const actual =
    await importActual<typeof import("../../assistant/model/assistantSessionDetach")>();
  return {
    ...actual,
    prepareAssistantSessionDetach: (...args: unknown[]) => mocks.prepare(...args),
  };
});

import { AssistantSessionDetachError } from "../../assistant/model/assistantSessionDetach";
import { AssistantSessionControl } from "./AssistantSessionControl";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.prepare.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === text || node.getAttribute("aria-label") === text,
  );

it("clears uncertainty and allows retry when Check status finds the session still supervised", async () => {
  const firstDetach = vi
    .fn()
    .mockRejectedValueOnce(
      new AssistantSessionDetachError(
        "The supervision source changed. Refresh before retrying.",
        true,
      ),
    );
  const retryDetach = vi.fn().mockResolvedValueOnce(undefined);
  mocks.prepare
    .mockResolvedValueOnce({ detached: false, detach: firstDetach })
    .mockResolvedValueOnce({ detached: false, detach: retryDetach });

  await act(async () => {
    root.render(
      createElement(AssistantSessionControl, {
        sessionId: "sess-1",
        cwd: "/repo",
        local: true,
        management: {
          assistant: true,
          jobId: "job-1",
        } as any,
      }),
    );
  });

  await act(async () => button("Take assistant off this session")!.click());
  await act(async () => button("Remove supervision")!.click());

  expect(document.body.textContent).toContain("Supervision removal could not be confirmed");
  expect(button("Remove supervision")).toBeUndefined();
  expect(button("Check status")).toBeDefined();

  // Check status succeeds and finds the session still supervised -> Remove supervision returns.
  await act(async () => button("Check status")!.click());
  expect(document.body.textContent).not.toContain("Supervision removal could not be confirmed");
  expect(button("Remove supervision")).toBeDefined();

  await act(async () => button("Remove supervision")!.click());
  expect(retryDetach).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Assistant supervision removed");
});
