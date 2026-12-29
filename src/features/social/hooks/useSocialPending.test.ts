// @vitest-environment happy-dom
import { act, Activity, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSocialPending } from "./useSocialPending";

let element: HTMLDivElement, root: Root;
let pending: ReturnType<typeof useSocialPending>;

function Probe() {
  const state = useSocialPending();
  return createElement(
    "button",
    { ref: () => void (pending = state) },
    state.any ? "Working" : "Ready",
  );
}
const show = (visible: boolean) =>
  act(async () =>
    root.render(
      createElement(Activity, {
        mode: visible ? "visible" : "hidden",
        children: createElement(Probe),
      }),
    ),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

it.each(["success", "failure"] as const)(
  "is ready again when the work ended in %s while its screen was hidden",
  async (outcome) => {
    await show(true);
    let settle!: () => void;
    const work = new Promise<void>((resolve, reject) => {
      settle = outcome === "success" ? resolve : () => reject(new Error("refused"));
    });
    let run!: Promise<unknown>;
    await act(async () => {
      run = pending.run("create", () => work).catch((cause: Error) => cause.message);
    });
    expect(element.textContent).toBe("Working");
    await show(false);
    await act(async () => {
      settle();
      await run;
    });
    await show(true);
    expect(element.textContent).toBe("Ready");
    const next = vi.fn(async () => "done");
    await act(async () => expect(await pending.run("create", next)).toBe("done"));
    expect(next).toHaveBeenCalledOnce();
  },
);

it("still shows work that is running when its screen comes back", async () => {
  await show(true);
  let settle!: () => void;
  await act(async () => {
    void pending.run("create", () => new Promise<void>((resolve) => (settle = resolve)));
  });
  await show(false);
  await show(true);
  expect(element.textContent).toBe("Working");
  await act(async () => settle());
  expect(element.textContent).toBe("Ready");
});
