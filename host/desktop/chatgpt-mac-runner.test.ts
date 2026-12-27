import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { createChatGptMacRunner, parseMacState } from "./chatgpt-mac-runner";
import type { openComputerUse } from "./chatgpt-input";
import type { DesktopRunner } from "./desktop-control-runner";

const APP = "com.apple.calculator";
const state = (rows: string[], title = "Hesap Makinesi") =>
  [`Window: "${title}", App: Hesap Makinesi.`, ...rows].join("\n");
const calculator = [
  "\t0 standart pencere Hesap Makinesi",
  "\t\t1 düğme Description: 5, ID: Five",
  "\t\t2 düğme Description: Eşittir",
];

/** Runs the real cells against a fake app, so the checks inside a cell are tested too. */
function fake(options: { connected?: boolean; windows?: { id: string; title: string }[] } = {}) {
  const screen = { text: state(calculator) };
  const app = {
    getAXState: vi.fn(async () => screen.text),
    click: vi.fn(async () => {}),
    typeText: vi.fn(async () => {}),
    pressKey: vi.fn(async () => {}),
  };
  const opened = vi.fn();
  const open = ((ports: { check: () => Promise<void> }) => {
    opened();
    const written: string[] = [];
    const context = createContext({
      cua: { getApp: async () => app },
      nodeRepl: { write: (text: string) => written.push(text) },
    });
    return {
      closed: false,
      connect: async () => options.connected ?? true,
      cell: async (code: string, sending?: () => void) => {
        await ports.check();
        sending?.();
        written.length = 0;
        await runInContext(
          `(async () => {${code.replace("var app", "globalThis.app")}})()`,
          context,
        );
        return [...written];
      },
      close: async () => {},
    };
  }) as unknown as typeof openComputerUse;
  const native = vi.fn<DesktopRunner>(async (_binary, args) => ({
    stdout: JSON.stringify({
      ok: true,
      command: "native",
      data: args.includes("list-windows")
        ? (options.windows ?? [{ id: "w-7", title: "Hesap Makinesi" }])
        : {},
    }),
    exitCode: 0,
  }));
  const runner = createChatGptMacRunner(native, open);
  const run = async (args: string[], useChatGpt = true) => {
    const result = await runner("helper", args, {
      signal: new AbortController().signal,
      useChatGpt,
    } as Parameters<DesktopRunner>[2]);
    return JSON.parse(result.stdout);
  };
  return { app, screen, native, opened, run, close: runner.close };
}
const snapshot = ["snapshot", "--app", APP, "-i"];

it("reads numbered rows and keeps text with line breaks in its own row", () => {
  const parsed = parseMacState(
    state(["\t0 window", "\t\t1 text Value: first", "7 second", "\t\t2 button", "Note: ignore"]),
  );
  expect(parsed?.rows.map((row) => row.text)).toEqual([
    "window",
    "text Value: first\n7 second",
    "button",
  ]);
  expect(parseMacState("Something else")).toBeUndefined();
});

it("observes through ChatGPT and clicks the row that was observed", async () => {
  const f = fake();
  const seen = await f.run(snapshot);
  expect(seen.data.window.id).toBe("w-7");
  const five = seen.data.tree.children[0];
  expect(five.text).toContain("ID: Five");
  // Another row appeared above: the same control now has another number.
  f.screen.text = state([calculator[0], "\t\t1 düğme New", "\t\t2 düğme Description: 5, ID: Five"]);
  const click = await f.run(["--headed", "click", "--timeout-ms", "5000", "--", five.ref_id]);
  expect(click.ok).toBe(true);
  expect(f.app.click).toHaveBeenCalledWith(2);
  f.close();
});

it("sends nothing when the control or its window is gone", async () => {
  const f = fake();
  const ref = (await f.run(snapshot)).data.tree.children[0].ref_id;
  for (const text of [state([calculator[0]]), state(calculator, "Another window")]) {
    f.screen.text = text;
    expect(await f.run(["click", "--", ref])).toMatchObject({
      ok: false,
      error: { code: "target_changed", disposition: { delivery: "not_delivered" } },
    });
  }
  expect(f.app.click).not.toHaveBeenCalled();
  f.close();
});

it("leaves a window ChatGPT does not show to the native helper", async () => {
  const f = fake({
    windows: [
      { id: "w-7", title: "Hesap Makinesi" },
      { id: "w-8", title: "Other" },
    ],
  });
  const seen = await f.run(["snapshot", "--app", APP, "--window-id", "w-8", "-i"]);
  expect(seen.command).toBe("native");
  f.close();
});

it("presses keys in the observed window and hides password values", async () => {
  const f = fake();
  f.screen.text = state(["\t0 window", "\t\t1 güvenli metin alanı Parola, Value: hunter2"]);
  expect(JSON.stringify(await f.run(snapshot))).not.toContain("hunter2");
  await f.run(["--headed", "press", "--app", APP, "--window-id", "w-7", "--", "cmd+c"]);
  expect(f.app.pressKey).toHaveBeenCalledWith("super+c");
  f.close();
});

it("uses the native helper after a failed connection instead of retrying every read", async () => {
  const f = fake({ connected: false });
  expect((await f.run(snapshot)).command).toBe("native");
  expect((await f.run(snapshot)).command).toBe("native");
  expect(f.opened).toHaveBeenCalledTimes(1);
});

it("never touches ChatGPT when it was not selected", async () => {
  const f = fake();
  await f.run(snapshot, false);
  expect(f.opened).not.toHaveBeenCalled();
});
