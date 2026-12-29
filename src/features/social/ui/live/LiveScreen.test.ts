// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RemoteMachine } from "../../../connections/public/protocol";
import { SocialModelTargetContext } from "../shell/SocialModelSource";
import type { SocialScreenProps } from "../shell/screens";

vi.mock("../../../live-stream", () => ({
  LiveStreamPanel: ({ onOpenAccounts }: { onOpenAccounts?: () => void }) =>
    onOpenAccounts
      ? createElement("button", { onClick: onOpenAccounts }, "Connect accounts")
      : null,
}));

import { LiveScreen } from "./LiveScreen";

let element: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const studio = { id: "m2", name: "Studio", endpoint: "https://studio.test" } as RemoteMachine;
const render = (props: Partial<SocialScreenProps>) =>
  act(() =>
    root.render(
      createElement(
        SocialModelTargetContext.Provider,
        { value: { machine: studio, cwd: "" } },
        createElement(LiveScreen, props),
      ),
    ),
  );
const button = (name: string) =>
  [...element.querySelectorAll("button")].find((node) => node.textContent?.trim() === name);

it("connects accounts on this computer, which streams, and not on the selected one", () => {
  const onNavigate = vi.fn();
  const open = vi.fn();
  render({ onNavigate, thisComputer: { open, retry: vi.fn() } });
  act(() => button("Connect accounts")!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("accounts", { connect: true });
  expect(onNavigate).not.toHaveBeenCalled();
});

it("says how to reach this computer's accounts when it is not connected", () => {
  const retry = vi.fn();
  render({ onNavigate: vi.fn(), thisComputer: { retry } });
  expect(button("Connect accounts")).toBeUndefined();
  expect(element.textContent).toContain("Settings → Devices & sharing");
  act(() => button("Try again")!.click());
  expect(retry).toHaveBeenCalledOnce();
});
