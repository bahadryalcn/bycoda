// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { BoardEpic } from "../model/epicClient";
import { EpicApprovalBar } from "./EpicPlanSteps";

it("retains declined replan feedback through retry and clears it only after acceptance", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onReplan = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const toggle = () => container.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
  const field = () => container.querySelector("textarea");
  const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  try {
    await act(async () =>
      root.render(
        createElement(EpicApprovalBar, {
          epic: { status: "awaiting-approval", taskIds: [] } as unknown as BoardEpic,
          busy: false,
          onApprove: vi.fn(),
          onReplan,
          onError: vi.fn(),
        }),
      ),
    );
    await act(toggle);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field(),
        "Preserve staged changes",
      );
      field()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(submit);
    expect(field()?.value).toBe("Preserve staged changes");
    await act(submit);
    expect(onReplan.mock.calls).toEqual([["Preserve staged changes"], ["Preserve staged changes"]]);
    expect(field()).toBeNull();
    await act(toggle);
    expect(field()?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
