import { expect, it, vi } from "vitest";
import { matchingVoiceWindows, readVoiceForeground } from "./voiceWindowFocus";
const platform = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../platform/tauri/platform", () => ({
  get IS_LINUX() {
    return platform.linux;
  },
}));

it("keeps ambiguous windows distinct and prefers an exact folded title", () => {
  const windows = [
    { id: "1", title: "Çalışma taslağı", app: "editor", pid: 3 },
    { id: "2", title: "ÇALIŞMA", app: "editor", pid: 4 },
  ];
  expect(matchingVoiceWindows(windows, "calis")).toEqual(windows);
  expect(matchingVoiceWindows(windows, "calisma")).toEqual([windows[1]]);
  expect(matchingVoiceWindows(windows, "missing")).toEqual([]);
});

it("asks the window list for the foreground window on Linux", async () => {
  platform.linux = true;
  try {
    const call = vi.fn(async () => ({
      windows: [
        { id: "1", title: "Mail", app: "mail", pid: 3 },
        { id: "2", title: "Plan", app: "editor", pid: 4, foreground: true },
      ],
    }));
    expect(await readVoiceForeground(call)).toEqual({ app: "editor", windowId: "2", pid: "4" });
    expect(call).toHaveBeenCalledWith("desktop.windows.list");
  } finally {
    platform.linux = false;
  }
});
