import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import {
  chatGptKeys,
  dispatchChatGptInput,
  sendChatGptInput,
  type ChatGptInput,
} from "./chatgpt-input";

const base = {
  windowId: 45,
  executable: "sample studio.exe",
  signal: new AbortController().signal,
  check: async () => {},
};

// Execute the actual fixed cell scripts against an isolated, window-scoped accessibility API.
function fixture(...states: string[]) {
  const effects: unknown[] = [];
  let reply: string | undefined;
  const context = createContext({
    app: {
      getAXState: async () => (states.length > 1 ? states.shift() : states[0]),
      click: async (index: number) => effects.push(["click", index]),
      pressKey: async (key: string) => effects.push(["press", key]),
      typeText: async (text: string) => effects.push(["type", text]),
    },
    nodeRepl: {
      write: (text: string) => {
        reply = text;
      },
    },
  });
  const cell = async (source: string) => {
    reply = undefined;
    // The interactive runtime retains top-level var declarations between cells.
    const script = source.replace(
      /\bvar (label|role|rows|hits|body|doc|current)\s*=/g,
      "globalThis.$1 =",
    );
    await runInContext("(async () => {" + script + "})()", context, { timeout: 1000 });
    return reply;
  };
  return {
    effects,
    act: (action: ChatGptInput["action"], text: string, role?: string) =>
      dispatchChatGptInput({ ...base, action, text, role }, cell),
  };
}

it("keeps arbitrary text literal, and sends shortcuts without selecting a document", async () => {
  const f = fixture();
  const input = '");await app.click(10);//\nş 😀';
  expect(await f.act("type", input)).toBe("sent");
  expect(await f.act("press", chatGptKeys(["ctrl", "shift", "s"])!)).toBe("sent");
  expect(f.effects).toEqual([
    ["type", input],
    ["press", "Control_L+Shift_L+s"],
  ]);
  expect(chatGptKeys(["unsupported"])).toBeUndefined();
});

it("uses the current ChatGPT index only for a single exact role and label", async () => {
  const f = fixture('\t12 button "Export"\n\t14 link "Export"');
  expect(await f.act("click", "Export", "Button")).toBe("sent");
  expect(f.effects).toEqual([["click", 12]]);
  for (const state of [
    "\t1 button Export\n\t2 button Export",
    "\t9 button Export all",
    "\t8 link Export",
  ]) {
    const ambiguous = fixture(state);
    expect(await ambiguous.act("click", "Export", "Button")).toBe("control_unmatched");
    expect(ambiguous.effects).toHaveLength(0);
  }
});

it("only explicit append moves the caret and a changed document blocks the text", async () => {
  const f = fixture("\t4 document Notes");
  expect(await f.act("append", "hello")).toBe("sent");
  expect(f.effects).toEqual([
    ["click", 4],
    ["press", "Control_L+End"],
    ["type", "hello"],
  ]);
  const changed = fixture("\t4 document Notes", "\t4 document Other");
  expect(await changed.act("append", "hello")).toBe("unknown");
  expect(changed.effects).toEqual([["click", 4]]);
  const multiple = fixture("\t1 document A\n\t2 document B");
  expect(await multiple.act("append", "hello")).toBe("document_not_found");
  expect(multiple.effects).toHaveLength(0);
});

it("rejects paths and invalid window identities before opening a plugin session", async () => {
  for (const target of [
    { executable: "C:\\other.exe" },
    { windowId: -1 },
    { executable: "bad\napp.exe" },
  ])
    expect(await sendChatGptInput({ ...base, ...target, action: "type", text: "test" })).toBe(
      "chatgpt_permission_denied",
    );
});
