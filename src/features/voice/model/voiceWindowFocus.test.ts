import { expect, it, vi } from "vitest";
import { directWindowFocus, focusVoiceWindow, readVoiceForeground } from "./voiceWindowFocus";
import { speakVoiceTurn } from "./voiceReplyPolicy";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async () => ({ app: "editor.exe", windowId: "b", pid: "21" }),
}));
const platform = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../platform/tauri/platform", () => ({
  get IS_LINUX() {
    return platform.linux;
  },
}));

it.each(["Chrome'u öne getir!", "Chrome uygulamasını öne getir", "Bring Chrome to front."])(
  "routes only standalone focus without a spoken preamble: %s",
  (text) => {
    expect(directWindowFocus(text)).toEqual({ app: "Chrome" });
    expect(speakVoiceTurn(text)).toBe(false);
    expect(speakVoiceTurn(text, "always")).toBe(true);
  },
);

it.each([
  "Chrome'u öne getirme",
  "Bring Mail and Chrome to the front",
  "Chrome ve Edge öne getir",
  "Bring the other window to front",
  "Onu öne getir",
  "Bring it to the front",
  "Bring Mail to front and send",
  "Should I bring Mail to front?",
  "Chrome'u aç",
  "Pencereyi öne getir",
])("leaves other requests to the assistant: %s", (text) => {
  expect(directWindowFocus(text)).toBeUndefined();
});

it.each(["Bring the window named Notes to the front", "Notes adlı pencereyi öne getir"])(
  "keeps a window title separate from the executable name: %s",
  (text) => {
    expect(directWindowFocus(text)).toEqual({ title: "Notes" });
  },
);

it("keeps multiword app names intact", () => {
  expect(directWindowFocus("Bring Visual Studio Code to the front")).toEqual({
    app: "Visual Studio Code",
  });
  expect(directWindowFocus("Google Chrome'u öne getir")).toEqual({ app: "Google Chrome" });
});

const windows = [
  { id: "a", title: "Notes – Work" },
  { id: "b", title: "Notes – Plan" },
];
function runner() {
  return vi
    .fn()
    .mockResolvedValueOnce({
      allowedApps: ["Editor"],
      status: { capabilities: { ready: true, physicalInputEnabled: true } },
    })
    .mockResolvedValueOnce({ windows })
    .mockResolvedValueOnce({
      snapshot: {
        app: "Editor",
        windowId: "b",
        snapshotId: "s",
        treeJson: '{"role":"window"}\n {"ref_id":"@s:e1"}',
      },
    })
    .mockResolvedValueOnce({ operation: { ok: true, delivery: "delivered_verified" } });
}

it("skips the advisor for exact apps and checks cancellation after a decision", async () => {
  const advise = vi.fn(async () => "Editor");
  await focusVoiceWindow({ app: "Editor", title: "Plan" }, runner(), () => true, advise);
  expect(advise).not.toHaveBeenCalled();
  const run = runner();
  await expect(
    focusVoiceWindow({ app: "Text Editor" }, run, () => !advise.mock.calls.length, advise),
  ).rejects.toThrow("active");
  expect(run).toHaveBeenCalledTimes(1);
  await focusVoiceWindow({ app: "Text Editor", title: "Plan" }, runner(), () => true, advise);
  expect(advise).toHaveBeenCalledWith("Text Editor", ["Editor"]);
});

it("chooses a unique named window and keeps its contents out of the cloud result", async () => {
  const run = runner();
  const result = await focusVoiceWindow({ title: "plan" }, run, () => true);
  expect(result).toEqual({ status: "completed", focused: true });
  expect(run.mock.calls.map(([args]) => args.action)).toEqual([
    "desktop.status",
    "desktop.windows.list",
    "desktop.snapshot",
    "desktop.act",
  ]);
  const last = run.mock.calls[3][0];
  expect(last.input).toEqual({
    action: "focus-window",
    snapshotId: "s",
    ref: "@s:e1",
    headed: true,
    requestId: last.requestId,
  });
});

it.each(["Notes", "Missing"])(
  "never guesses when title %s matches several or no windows",
  async (title) => {
    const run = runner();
    await expect(focusVoiceWindow({ app: "Editor", title }, run, () => true)).rejects.toThrow(
      "unique",
    );
    expect(run).toHaveBeenCalledTimes(2);
  },
);

it("does not focus after the user changes the target during observation", async () => {
  const run = runner();
  await expect(
    focusVoiceWindow({ app: "Editor", title: "Plan" }, run, () => run.mock.calls.length < 3),
  ).rejects.toThrow("active");
  expect(run).toHaveBeenCalledTimes(3);
});

it("does not report unverified focus as success or retry the input", async () => {
  const run = runner();
  const result = await focusVoiceWindow(
    { app: "Editor", title: "Plan" },
    async (args) => {
      if (args.action === "desktop.act")
        return { operation: { ok: true, delivery: "delivered_unverified" } };
      return run(args);
    },
    () => true,
  );
  expect(result.status).toBe("uncertain");
  expect(run).toHaveBeenCalledTimes(3);
});

it("prefers a whole title to a substring even with omitted Turkish diacritics", async () => {
  const run = runner();
  const result = await focusVoiceWindow(
    { app: "Editor", title: "calisma" },
    async (args) => {
      const response = await run(args);
      if (args.action === "desktop.windows.list")
        return {
          windows: [
            { ...windows[0], title: "Çalışma taslağı" },
            { ...windows[1], title: "ÇALIŞMA" },
          ],
        };
      return response;
    },
    () => true,
  );
  expect(result).toMatchObject({ focused: true });
  expect(run.mock.calls[2][0].input).toMatchObject({ windowId: "b" });
});

it.each([true, false])(
  "prefers the current document on app-only focus with a foreground flag %s",
  async (hasFlag) => {
    const run = runner();
    const result = await focusVoiceWindow(
      { app: "Editor" },
      async (args) => {
        const response = await run(args);
        if (args.action === "desktop.windows.list")
          return {
            windows: windows.map((w, i) => ({
              ...w,
              pid: 20 + i,
              app: "Editor",
              ...(hasFlag ? { foreground: i === 1 } : {}),
            })),
          };
        return response;
      },
      () => true,
    );
    expect(result).toMatchObject({ focused: true });
    expect(run.mock.calls[2][0].input).toMatchObject({ windowId: "b" });
  },
);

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

it("stops before input on a replaced window", async () => {
  const run = runner();
  await expect(focusVoiceWindow({ app: "Editor" }, run, () => true)).rejects.toThrow("changed");
  expect(run).toHaveBeenCalledTimes(3);
});

it("does not request a snapshot or input without physical input permission", async () => {
  const run = vi
    .fn()
    .mockResolvedValue({ status: { capabilities: { ready: true, physicalInputEnabled: false } } });
  await expect(focusVoiceWindow({ app: "Editor" }, run, () => true)).rejects.toThrow(
    "physical input",
  );
  expect(run).toHaveBeenCalledTimes(1);
});
