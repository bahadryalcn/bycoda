// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SshSetupPromptForm } from "./SshSetupPromptForm";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows progress on the pressed answer, not on the other one", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onRespond = vi.fn(() => new Promise<boolean>(() => undefined));
  await act(async () =>
    root.render(
      createElement(SshSetupPromptForm, {
        prompt: { id: "p", message: "Trust this host?", confirm: true },
        onRespond,
      }),
    ),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((entry) => entry.textContent?.includes(label))!;

  await act(async () => button("Reject").click());

  expect(onRespond).toHaveBeenCalledExactlyOnceWith("no");
  expect(button("Reject").getAttribute("aria-busy")).toBe("true");
  expect(button("Trust host and continue").getAttribute("aria-busy")).not.toBe("true");
  expect(button("Trust host and continue").getAttribute("aria-disabled")).toBe("true");

  act(() => root.unmount());
  container.remove();
});
