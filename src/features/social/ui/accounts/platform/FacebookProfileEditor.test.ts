// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { SocialAccount } from "../../../model/social";
import type { SocialClient } from "../../../model/socialClient";
import { FacebookProfileEditor } from "./FacebookProfileEditor";

it("keeps both Page drafts and submits only the reviewed identity field", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const browserProfileUpdate = vi.fn(async () => ({ name: "Studio" }));
  const client = { browserProfileUpdate } as unknown as SocialClient;
  const account = { id: "page", name: "Page", connection: "browser" } as SocialAccount;
  const type = (field: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(
      (node) => node.textContent === label,
    );
    expect(button, label).toBeTruthy();
    await act(async () => button?.click());
  };
  try {
    act(() => root.render(createElement(FacebookProfileEditor, { account, client })));
    const [name, username] = element.querySelectorAll("input");
    type(name!, "Studio");
    type(username!, "studio.team");
    expect(name!.value).toBe("Studio");
    expect(username!.value).toBe("studio.team");
    await press("Save name");
    expect(browserProfileUpdate).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Studio");
    await press("Save");
    expect(browserProfileUpdate).toHaveBeenCalledWith("page", "facebook", { name: "Studio" });
    expect(name!.value).toBe("");
    expect(username!.value).toBe("studio.team");
  } finally {
    act(() => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
  }
});
