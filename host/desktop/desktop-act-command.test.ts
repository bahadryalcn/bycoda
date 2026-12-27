import { expect, it } from "vitest";
import { desktopActArgs } from "./desktop-act-command";

type Act = Parameters<typeof desktopActArgs>[0];
const act = (action: string, extra: object = {}) =>
  ({ op: "act", requestId: "r", snapshotId: "s", ref: "@s1:e1", action, ...extra }) as Act;
const target = { app: "com.apple.finder", windowId: "w-7" };

it("gives agent-desktop only the options its key press accepts", () => {
  expect(desktopActArgs(act("press", { text: "cmd+n" }), target)).toEqual([
    "press",
    "--app",
    "com.apple.finder",
    "--window-id",
    "w-7",
    "--",
    "cmd+n",
  ]);
  expect(desktopActArgs(act("press", { text: "cmd+n" }), target, 42)).toContain("--timeout-ms");
});

it("uses the window command names of the chosen driver", () => {
  expect(desktopActArgs(act("minimize-window"), target)[0]).toBe("minimize");
  expect(desktopActArgs(act("minimize-window"), target, 42)[0]).toBe("minimize-window");
});
