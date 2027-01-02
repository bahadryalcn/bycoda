import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { encodePng } from "../devices/device-frame-fit";
import { operatorWindow } from "./operator-target";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";
import { validateConversationTool } from "../conversation/conversation-tools";
import type {
  DesktopControlRequest,
  DesktopControlResponse,
} from "../../src/shared/model/host-contracts/desktop-control";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});
const window = { app: "Studio", pid: 11, id: "51", title: "Document", foreground: true };
const read = { kind: "read" };
const press = { kind: "press", keys: ["4", "3", "multiply", "2", "2", "enter"] };
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "operator-"));
  const store = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const state = {
    windows: [window] as NonNullable<DesktopControlResponse["windows"]>,
    text: "",
    tree: "",
    calls: [] as string[],
    beforeList: () => {},
    approve: undefined as (() => void) | undefined,
    effects: [] as DesktopControlRequest[],
    titles: [] as (string | undefined)[],
    shots: 0,
    frame: "",
    watches: 0,
    launchReport: undefined as DesktopControlResponse["windows"],
    effect: (_input: DesktopControlRequest) => {},
    uncertain: false,
    abort: new AbortController(),
  };
  const desktop = {
    actReceipt: vi.fn(),
    permission: async () => ({ mode: state.approve ? ("ask" as const) : ("full" as const) }),
    watchOperator: async <T>(_caller: string, run: (signal: AbortSignal) => Promise<T>) => {
      state.watches++;
      return run(state.abort.signal);
    },
    request: async (input: DesktopControlRequest): Promise<DesktopControlResponse> => {
      state.calls.push(input.op);
      switch (input.op) {
        case "status":
          return {
            status: { enabled: true, stopped: false, capabilities: { ready: true, byPilot: true } },
          } as DesktopControlResponse;
        case "windows.list":
          state.beforeList();
          return { windows: state.windows };
        case "snapshot":
          if (!state.tree) throw new Error("Tree unavailable");
          return {
            snapshot: {
              snapshotId: "s",
              windowId: input.windowId!,
              app: input.app,
              complete: true,
              treeJson: state.tree,
            },
          };
        case "screenshot":
          state.shots++;
          return {
            screenshot: {
              app: window.app,
              windowId: input.windowId!,
              width: 800,
              height: 600,
              mimeType: "image/png",
              data: state.frame || "masked-" + state.text.length,
            },
          };
        case "ocr":
          return {
            ocr: {
              engine: "native",
              scope: "window",
              width: 800,
              height: 600,
              fullText: state.text,
              matches: state.text
                ? [{ text: state.text, x: 0.4, y: 0.6, width: 0.1, height: 0.03 }]
                : [],
            },
          };
        case "pointer":
        case "act":
        case "window":
        case "launch":
          state.effects.push(input);
          state.titles.push(operatorWindow.getStore()?.title);
          state.effect(input);
          return {
            windows: input.op === "launch" ? state.launchReport : undefined,
            operation: {
              ok: !state.uncertain,
              state: "settled",
              delivery: state.uncertain ? "unknown" : "delivered_unverified",
              requestId: input.requestId,
              retry: "unsafe",
            },
          };
        default:
          throw new Error(input.op);
      }
    },
  };
  const tools = new ConversationDesktopControlTools({
    store,
    environmentId: "test",
    platform: "win32",
    desktop,
    approveOperation: async ({ operationHash }) => {
      state.approve?.();
      return { approved: true, operationHash };
    },
    presence: async () => ({ supported: true, locked: false, ownerPresent: true }),
  });
  async function run(steps: unknown[], requestId = "one") {
    const args = { action: "operate", requestId, steps };
    validateConversationTool("desktop.workflow", args);
    const response = await tools.call(
      "desktop.workflow",
      args,
      { kind: "assistant-thread", threadId: "thread", projectId: "project", provider: "assistant" },
      dir,
      () => true,
    );
    return { ...response, report: JSON.parse(response.dataJson!) };
  }
  return { state, run, store };
}

it("resolves named actions again even when the title stays unchanged", async () => {
  const { state, run } = await fixture();
  state.text = "Open";
  let lists = 0;
  state.beforeList = () => {
    if (++lists === 2) state.text = "Delete";
  };
  const result = await run([{ kind: "click", target: { text: "Open" } }]);
  expect(state.effects).toEqual([]);
  expect(result.report.steps[0].delivery).toBe("not_delivered");
});

it("observes the focused control again after an approval", async () => {
  const { state, run } = await fixture();
  state.tree = JSON.stringify({ role: "textfield", name: "A", states: ["focused"] });
  state.approve = () => {
    state.tree = JSON.stringify({ role: "textfield", name: "B", states: ["focused"] });
  };
  const result = await run([{ kind: "type", text: "Draft" }]);
  expect(result.report).toMatchObject({
    reason: "target_changed",
    steps: [{ delivery: "not_delivered" }],
  });
  expect(state.effects).toEqual([]);
});

it("carries a whole gesture to the driver and waits until a text is gone", async () => {
  const { state, run } = await fixture();
  const first = await run([read]);
  const at = (x: number) => ({ frameId: first.report.observation.frameId, x, y: 0.5 });
  const gesture = { via: [{ x: 0.3, y: 0.9 }], button: "right", modifiers: ["shift"], holdMs: 60 };
  await run([{ kind: "drag", target: at(0.1), to: at(0.9), ...gesture }], "drag");
  expect(state.effects.at(-1)).toMatchObject({ op: "pointer", action: "drag", ...gesture });
  await run([{ kind: "click", target: at(0.1), modifiers: ["ctrl"], holdMs: 90 }], "click");
  expect(state.effects.at(-1)).toMatchObject({ modifiers: ["ctrl"], holdMs: 90 });
  await run([{ kind: "press", keys: "right", holdMs: 70 }], "press");
  expect(state.effects.at(-1)).toMatchObject({ action: "press", keys: "right", holdMs: 70 });

  state.text = "Uploading";
  let lists = 0;
  state.beforeList = () => {
    if (++lists === 6) state.text = "Ready";
  };
  const wait = { kind: "wait", timeoutMs: 4000, expect: { gone: "Uploading" } };
  expect((await run([wait], "gone")).report).toMatchObject({ state: "completed", verified: true });
  state.text = "Uploading";
  expect((await run([{ ...wait, timeoutMs: 50 }], "still")).report).toMatchObject({
    reason: "expectation_mismatch",
  });
});

it("checks focus between separately approved keys against current field contents", async () => {
  const { state, run } = await fixture();
  const tree = () =>
    JSON.stringify({
      role: "textfield",
      name: "Value",
      states: ["focused"],
      value: state.text,
    });
  state.tree = tree();
  state.approve = () => {};
  state.effect = () => {
    state.text += "1";
    state.tree = tree();
  };
  await run([{ kind: "press", keys: ["1", "1"] }]);
  expect(state.text).toBe("11");
});

it("types into the clicked field and confirms a second occurrence", async () => {
  const { state, run } = await fixture();
  const target = { role: "textfield", name: "Location" };
  const field = (focused: boolean) =>
    JSON.stringify({
      ...target,
      states: focused ? ["focused"] : [],
      point: { x: 0.3, y: 0.1 },
    });
  state.tree = field(false);
  state.text = "Draft";
  state.effect = (input) => {
    if (input.op === "pointer" && input.action === "click") state.tree = field(true);
    else state.text += " Draft";
  };
  const result = await run([{ kind: "type", target, text: "Draft" }]);
  expect(state.effects).toMatchObject([{ action: "click" }, { action: "type" }]);
  expect(result.report.verified).toBe(true);
});

it("does not type into a protected focus or redirect a named field", async () => {
  const { state, run } = await fixture();
  state.tree = JSON.stringify({ role: "password", states: ["focused", "protected"] });
  await run([{ kind: "type", text: "Draft" }]);
  expect(state.effects).toHaveLength(0);
  state.tree = JSON.stringify({ role: "textfield", name: "To", point: { x: 0.5, y: 0.5 } });
  state.effect = () => {
    state.tree = JSON.stringify({ role: "document", name: "Body", states: ["focused"] });
  };
  await run([{ kind: "type", target: { role: "textfield", name: "To" }, text: "Draft" }], "two");
  expect(state.effects).toMatchObject([{ action: "click" }]);
});

it("keeps a prior point usable across distant animation and rejects a changed target", async () => {
  const { state, run } = await fixture();
  const pixels = new Uint8Array(160 * 120 * 3);
  const picture = async () => (await encodePng(160, 120, pixels)).toString("base64");
  state.frame = await picture();
  const frameId = (await run([read])).report.observation.frameId;
  const click = { kind: "click", target: { x: 0.5, y: 0.5, frameId } };
  pixels.fill(255, 0, 160 * 10 * 3);
  // A two-pixel caret blinks at the very point being targeted.
  for (let row = 50; row < 70; row++) {
    const p = (row * 160 + 80) * 3;
    pixels.fill(255, p, p + 6);
  }
  state.frame = await picture();
  await run([click], "two");
  expect(state.effects).toHaveLength(1);
  pixels.fill(255);
  state.frame = await picture();
  expect((await run([click], "three")).report.reason).toBe("stale_frame");
  expect(state.effects).toHaveLength(1);
});

it("does not watch reads or waits and immediately offers ambiguous launch windows", async () => {
  const { state, run } = await fixture();
  await run([read, { kind: "wait", timeoutMs: 1 }]);
  expect(state.watches).toBe(0);
  state.windows = ["1", "2"].map((id) => ({ ...window, id, foreground: false }));
  const result = await run([{ kind: "launch", app: window.app }], "two");
  expect(result.report.reason).toBe("multiple_windows");
  expect(result.report.windows.map((w: typeof window) => w.id)).toEqual(["1", "2"]);
  expect(state.calls.filter((call) => call === "windows.list").length).toBeLessThan(10);
  state.windows[0].foreground = true;
  state.launchReport = [state.windows[0]];
  const ambiguous = await run([{ kind: "launch", app: window.app }], "three");
  expect(ambiguous.report.reason).toBe("multiple_windows");
});

it("stops on a contradictory expectation, including when the next command could send text", async () => {
  const { state, run } = await fixture();
  state.effect = () => {
    state.text = "Wrong";
  };
  const result = await run([
    { kind: "press", keys: "space", expect: { text: "Ready" } },
    { kind: "type", text: "Draft" },
  ]);
  expect(result.report).toMatchObject({
    state: "delivered_unverified",
    reason: "expectation_mismatch",
    observation: { ocrText: "Wrong" },
  });
  expect(state.effects).toHaveLength(1);
});
it("grounds a named control, observes a changed accessible value and hides secure values", async () => {
  const { state, run } = await fixture();
  state.tree = JSON.stringify({ name: "Verify", role: "button", point: { x: 0.6, y: 0.7 } });
  state.effect = () => {
    state.tree = JSON.stringify({
      role: "window",
      children: [
        { role: "text", value: "Ready" },
        { role: "password", value: "private value" },
      ],
    });
  };
  const result = await run([
    { kind: "click", target: { role: "button", name: "Verify" }, expect: { text: "Ready" } },
  ]);
  expect(result.report.verified).toBe(true);
  expect(result.dataJson).not.toContain("private value");
  expect(state.effects[0]).toMatchObject({ action: "click", x: 0.6, y: 0.7 });
});
it("continues after copying without visible change and reads the pasted value", async () => {
  const { state, run } = await fixture();
  state.effect = (input) => {
    if (input.op === "pointer" && input.keys === "ctrl+v") state.text = "Pasted";
  };
  const result = await run([
    { kind: "press", keys: "ctrl+c" },
    { kind: "press", keys: "ctrl+v" },
    read,
  ]);
  expect(result.report).toMatchObject({
    state: "delivered_unverified",
    verified: false,
    reason: "unverified_step_1",
    observation: { ocrText: "Pasted" },
    steps: [
      { delivery: "delivered_unverified", changes: [] },
      { delivery: "delivered_verified" },
      { delivery: "delivered_verified" },
    ],
  });
  expect(state.effects).toHaveLength(2);
});
it("continues typing and pressing keys across changes to title and bounds", async () => {
  const { state, run } = await fixture();
  state.effect = (input) => {
    if (input.op !== "pointer") return;
    state.text += input.text ?? input.keys;
    state.windows = [
      { ...window, title: "*" + state.text, bounds: { x: 0, y: 0, width: 500, height: 400 } },
    ];
  };
  const result = await run([
    { kind: "type", text: "a" },
    { kind: "press", keys: ["b", "c"] },
    read,
  ]);
  expect(result.report).toMatchObject({ verified: true, observation: { ocrText: "abc" } });
  expect(result.report.steps[0].changes).toEqual(expect.arrayContaining(["title", "bounds"]));
});
it("attributes delayed readback to the preceding input without resending it", async () => {
  const { state, run } = await fixture();
  state.beforeList = () => {
    if (state.shots === 2) state.text = "Delayed";
  };
  const result = await run([{ kind: "type", text: "Delayed" }, read]);
  expect(result.report).toMatchObject({
    verified: true,
    steps: [{ delivery: "delivered_verified" }, { delivery: "delivered_verified" }],
    observation: { ocrText: "Delayed" },
  });
  expect(state.effects).toHaveLength(1);
});
it("re-resolves a visible target after a title update and refuses a moved frame", async () => {
  const { state, run } = await fixture();
  state.text = "Old";
  let lists = 0;
  state.beforeList = () => {
    if (++lists === 3) {
      state.windows = [{ ...window, title: "New title" }];
      state.text = "Show";
    }
  };
  const result = await run([read, { kind: "click", target: { text: "Show" } }]);
  expect(state.effects[0]).toMatchObject({ action: "click", x: 0.4, y: 0.6 });
  state.windows = [
    { ...window, title: "New title", bounds: { x: 100, y: 0, width: 800, height: 600 } },
  ];
  const moved = await run(
    [{ kind: "click", target: { frameId: result.report.observation.frameId, x: 0.4, y: 0.6 } }],
    "moved",
  );
  expect(moved.report.reason).toBe("stale_frame");
  expect(state.effects).toHaveLength(1);
});
it("refuses a different document in the same window immediately before dispatch", async () => {
  const { state, run } = await fixture();
  const editor = (value: string) =>
    JSON.stringify({ role: "textbox", name: "Body", states: ["focused"], value });
  state.tree = editor("Draft");
  let lists = 0;
  state.beforeList = () => {
    if (++lists === 3) {
      state.windows = [{ ...window, title: "Other file" }];
      state.tree = editor("Other text");
    }
  };
  const result = await run([{ kind: "type", text: "Draft only" }]);
  expect(result.report.reason).toBe("target_changed");
  expect(state.effects).toHaveLength(0);
});
it.each([false, true])(
  "clicks an element by its accessible name although each look gives it a new ref (moved=%s)",
  async (moved) => {
    const { state, run } = await fixture();
    Object.defineProperty(state, "tree", {
      get: () => {
        const look = state.calls.filter((op) => op === "snapshot").length;
        const ref_id = `@look-${look}:${moved && look > 1 ? "e9" : "e4"}`;
        return JSON.stringify({ role: "button", name: "Save", ref_id });
      },
    });
    const result = await run([{ kind: "click", target: { role: "button", name: "Save" } }]);
    if (moved) {
      expect(result.report.reason).toBe("target_changed");
      expect(state.effects).toHaveLength(0);
    } else expect(state.effects).toMatchObject([{ op: "act", ref: "@look-1:e4" }]);
  },
);
it("checks a read expectation only against the requested field", async () => {
  const { state, run } = await fixture();
  state.tree = JSON.stringify({
    role: "text",
    name: "Status",
    value: "Pending",
    states: ["focused"],
  });
  state.text = "Ready";
  const result = await run([{ ...read, target: { focus: true }, expect: { text: "Ready" } }]);
  expect(result.report.reason).toBe("expectation_mismatch");
  expect(result.report.steps[0].text).toBe("Pending");
});
it.each([false, true])(
  "rechecks the focused document on an ambient title change (replaced=%s)",
  async (replaced) => {
    const { state, run } = await fixture();
    state.text = "Draft notes";
    let lists = 0;
    state.beforeList = () => {
      if (++lists === 3) {
        state.windows = [{ ...window, title: "New title" }];
        if (replaced) state.text = "Another document";
      }
    };
    state.effect = () => {
      state.text += "!";
    };
    const result = await run([read, { kind: "type", text: "!" }]);
    if (replaced) {
      expect(result.report.reason).toBe("target_changed");
      expect(state.effects).toHaveLength(0);
    } else {
      expect(result.report.verified).toBe(true);
      expect(state.effects[0]).toMatchObject({ action: "type" });
      expect(state.titles).toEqual(["New title"]);
    }
  },
);
it("bounds driver calls for launch, six keys and a read, without storing readback", async () => {
  const { state, run, store } = await fixture();
  const target = { role: "text", name: "Display" };
  state.effect = () => {
    state.tree = JSON.stringify({
      role: "window",
      children: [
        {
          ...target,
          value: state.effects.length === 7 ? "Displayed result" : String(state.effects.length),
        },
        { role: "button", name: "Clear" },
        { role: "button", name: "Back" },
      ],
    });
  };
  const result = await run([{ kind: "launch", app: "Studio" }, press, read]);
  const counts = Object.fromEntries(
    [...new Set(state.calls)].map((op) => [op, state.calls.filter((x) => x === op).length]),
  );
  expect(counts).toEqual({
    status: 1,
    launch: 1,
    pointer: 6,
    "windows.list": 11,
    snapshot: 2,
    ocr: 1,
    screenshot: 1,
  });
  expect(result.report.observation.accessibilityText).toContain("Displayed result");
  for (const step of result.report.steps) expect(step.elapsedMs).toBeGreaterThanOrEqual(0);
  const targeted = await run([{ ...read, target }], "targeted");
  expect(targeted.report.steps[0].text).toBe("Displayed result");
  const receipt = await store.db
    .prepare("SELECT report FROM bypilot_runs WHERE request=?")
    .get("targeted");
  expect(String(receipt?.report)).not.toContain("Displayed result");
});
it("rejects an over-budget batch before the first effect", async () => {
  const { state, run } = await fixture();
  await expect(
    run([press, { kind: "type", text: "X".repeat(9999) }, { kind: "type", text: "ab" }]),
  ).rejects.toThrow();
  expect(state.effects).toHaveLength(0);
});
it("reads the displayed result of a key sequence with no tree, then observes a duplicate without retyping", async () => {
  const { state, run } = await fixture();
  state.effect = () => {
    state.text = state.effects.length === 6 ? "946" : String(state.effects.length);
  };
  const steps = [press, read];
  const first = await run(steps);
  expect(first.report).toMatchObject({ verified: true, observation: { ocrText: "946" } });
  expect(first.screenshot?.data).toBe("masked-3");
  state.text = "new display";
  expect((await run(steps)).report.observation.ocrText).toBe("new display");
  expect(state.effects.map((i) => "keys" in i && i.keys)).toEqual(press.keys);
});
it("follows only a newly opened owned menu and clicks the observed item", async () => {
  const { state, run } = await fixture();
  state.effect = () => {
    if (state.effects.length === 1) {
      state.windows = [
        { ...window, foreground: false },
        { ...window, id: "52", title: "Menu", transientFor: window.id },
      ];
      state.text = "Details";
    } else state.text = "Shown";
  };
  const result = await run([
    { kind: "press", keys: ["alt+f"] },
    { kind: "click", target: { text: "Details" } },
  ]);
  expect(result.report.verified).toBe(true);
  expect(state.effects[1]).toMatchObject({ windowId: "52", x: 0.4, y: 0.6 });
});
it("stops before typing into a second document in the same process", async () => {
  const { state, run } = await fixture();
  state.effect = () => {
    state.windows = [{ ...window, id: "52" }];
  };
  expect((await run([press])).report.reason).toBe("target_changed");
  expect(state.effects).toHaveLength(1);
});
it("rejects a stale frame and returns fresh masked evidence", async () => {
  const { state, run } = await fixture();
  const old = (await run([read])).report.observation.frameId;
  state.text = "changed";
  const result = await run([{ kind: "click", target: { frameId: old, x: 0.25, y: 0.3 } }], "two");
  expect(result.report.reason).toBe("stale_frame");
  expect(result.screenshot?.data).toBe("masked-7");
  expect(state.effects).toHaveLength(0);
});
it("never repeats an uncertain effect and never stores screen text in a receipt", async () => {
  const { state, run, store } = await fixture();
  state.uncertain = true;
  state.text = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456789";
  const first = await run([press, read]);
  expect(first.report.verified).toBe(false);
  expect(first.dataJson).not.toContain("abcdefghijklmnopqrstuvwxyz");
  await run([press, read]);
  await expect(run([read])).rejects.toThrow("original request");
  const receipt = await store.db
    .prepare("SELECT report FROM bypilot_runs WHERE request=?")
    .get("one");
  expect(String(receipt?.report)).not.toContain("Bearer");
  expect(String(receipt?.report)).not.toContain("masked-");
  expect(state.effects).toHaveLength(1);
});
it("binds launch, explicit focus, Unicode typing, wait and read to the same document", async () => {
  const { state, run } = await fixture();
  state.tree = JSON.stringify({ role: "document", states: ["focused"] });
  state.windows = [];
  state.effect = (input) => {
    if (input.op === "launch") state.windows = [{ ...window, foreground: false }];
    if (input.op === "window") state.windows = [window];
    if (input.op === "pointer") state.text = input.text!;
  };
  const result = await run([
    { kind: "launch", app: "Studio" },
    { kind: "focus", app: "Studio", windowId: "51" },
    { kind: "type", target: { focus: true }, text: "Örnek 🪴" },
    { kind: "wait", timeoutMs: 100, expect: { text: "Örnek 🪴" } },
    read,
  ]);
  expect(result.report).toMatchObject({ verified: true, observation: { ocrText: "Örnek 🪴" } });
  expect(state.effects[2]).toMatchObject({
    action: "write",
    writeMode: "insert-at-caret",
    pid: 11,
    windowId: "51",
    expectedTitle: "Document",
  });
});
it("reports owner takeover between keys without capturing the owner's next window", async () => {
  const { state, run } = await fixture();
  state.effect = () => {
    state.text = "owner";
    state.windows = [{ ...window, id: "99" }];
    state.abort.abort("owner_takeover");
  };
  const result = await run([press]);
  expect(result.report).toMatchObject({
    reason: "owner_takeover",
    observation: { unavailable: true },
  });
  expect(state.shots).toBe(1);
  expect(state.effects).toHaveLength(1);
});
