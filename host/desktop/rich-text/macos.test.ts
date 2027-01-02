import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { MACOS_DOCUMENT_WRITE } from "./macos";

function run(scenario: string, writeMode = "insert-at-caret") {
  const title =
    scenario === "localized"
      ? "Örnek - Google Dokümanlar"
      : scenario === "docs"
        ? "Example - Google Docs"
        : "Draft";
  const win = { AXTitle: title, number: 13 };
  const parent = {
    AXRole: scenario === "address" ? "AXToolbar" : "AXWebArea",
    AXParent: win,
    AXDOMClassList: scenario === "docs" ? ["docs-texteventtarget-iframe"] : [],
  };
  const field = {
    AXParent: parent,
    AXRole: scenario === "localized" ? "AXGroup" : "AXTextArea",
    AXEditable: scenario === "localized",
    AXValue: "original",
    AXSelectedText: scenario === "selected" ? "original" : "",
    AXSubrole: scenario === "password" ? "AXSecureTextField" : "",
  };
  // What follows the caret after Command+Down.
  const tail =
    { "word-mark": "\r", "word-two-marks": "\r\r", "word-text": "x\r", "plain-newline": "\n" }[
      scenario
    ] ?? "";
  if (scenario === "paragraphs") field.AXValue = "one\ntwo";
  field.AXValue += tail;
  const app = scenario === "canvas" ? {} : { AXFocusedWindow: win, AXFocusedUIElement: field };
  // Where the caret is; "unreadable" hides it from accessibility.
  let caret = scenario === "middle" ? 4 : field.AXValue.length - tail.length;
  if (scenario === "selected") caret = 0;
  if (scenario !== "unreadable" && scenario !== "wrong-place")
    Object.defineProperties(field, {
      AXNumberOfCharacters: { get: () => field.AXValue.length, enumerable: true },
      AXSelectedTextRange: {
        get: () => ({ location: caret, length: field.AXSelectedText.length }),
        enumerable: true,
      },
    });
  if (scenario === "wrong-place") caret = 1;
  const input = {
    app: scenario.startsWith("word") ? "Microsoft Word" : "Google Chrome",
    pid: 4,
    windowId: "13",
    expectedTitle: title,
    target: "window",
    text: scenario === "lines" ? "bir\n\niki" : "123456789012345🍀new",
    writeMode,
    focusedOnly: scenario === "selected",
    visualBody: scenario === "canvas" ? { x: 0.5, y: 0.6 } : undefined,
  };
  const chunks: string[] = [];
  const $ = Object.assign((key: string) => key, {
    AXUIElementCreateApplication: () => app,
    IsSecureEventInputEnabled: () => scenario === "secure-input",
    AXUIElementSetMessagingTimeout() {},
    AXUIElementCopyAttributeValue(node: Record<string, unknown>, key: string, ref: unknown[]) {
      if (scenario === "unreadable-secret" && key === "AXSubrole") return -25204;
      ref[0] = node[key];
      return key in node ? 0 : -25205;
    },
    CFEqual: Object.is,
    NSMutableData: {
      dataWithLength: (size: number) => ({ mutableBytes: size === 16 ? {} : null }),
    },
    AXValueGetValue(value: object, type: number, out: object) {
      if (type !== 4) return false;
      Object.assign(out, value);
      return true;
    },
    NSValue: { valueWithBytesObjCType: (bytes: object) => ({ rangeValue: bytes }) },
    NSString: {
      stringWithString: (value: string) => ({
        length: value.length,
        dataUsingEncoding: () => ({ bytes: value }),
      }),
    },
    CGEventCreateKeyboardEvent: (_source: unknown, _key: number, down: boolean) => ({ down }),
    CGEventKeyboardSetUnicodeString(event: { text: string }, _length: number, text: string) {
      event.text = text;
    },
    CGEventPostToPid(pid: number, event: { down: boolean; text: string }) {
      if (!event.down || pid !== input.pid) return;
      chunks.push(event.text);
      const typed = event.text.replace("\r", "\n");
      if (scenario === "edited-title") win.AXTitle = "*" + title;
      if (scenario === "opaque") return;
      if (field.AXSelectedText) {
        field.AXValue = tail;
        caret = 0;
      }
      field.AXSelectedText = "";
      field.AXValue = field.AXValue.slice(0, caret) + typed + field.AXValue.slice(caret);
      caret += typed.length;
      if (scenario === "rewrites") field.AXValue = field.AXValue.replace("orig", "");
    },
  });
  const result = runInNewContext(
    MACOS_DOCUMENT_WRITE + "\nwriteDocument(input)",
    {
      $,
      input,
      Ref: () => [],
      ObjC: {
        import() {},
        bindFunction() {},
        unwrap: (v: unknown) => v,
        deepUnwrap: (v: unknown) => v,
      },
      isScreenLocked: () => false,
      getFrontmostPid: () => 4,
      exactFront: () => scenario !== "other-window",
      axWindowNumber: (node: { number: number }) => String(node.number),
      keyCodeFor: (_char: string, code: number) => ({ code }),
      eventSource: () => ({}),
      setModifiers() {},
      delay() {},
      inputStopped: () => scenario === "takeover" && chunks.length > 0,
      verifyCgWindow: () => ({ ok: true, onscreen: true, title: win.AXTitle, bounds: {} }),
      mapNormalizedPoint: () => ({ x: 100, y: 200 }),
      hitsWindow: () => true,
      postMouseEvent: () => {},
      postKeyCode(code: number) {
        if (code === 0) field.AXSelectedText = scenario === "partial" ? "ori" : field.AXValue;
        if (scenario === "paragraphs") field.AXSelectedText = field.AXValue.replace("\n", "");
        if (scenario === "changed") field.AXValue += "!";
        return true;
      },
      sentUnverified: () => ({ delivery: "delivered_unverified" }),
    },
    { timeout: 1000 },
  );
  return { result, chunks, text: field.AXValue };
}
const simulate = (scenario: string, writeMode?: string) => {
  const { result, chunks } = run(scenario, writeMode);
  return { delivery: result.delivery, chunks };
};
it("recognizes an editable document independent of the localized window title", () => {
  expect(simulate("localized").delivery).toBe("delivered_verified");
});
it("keeps writing to the same focused editor after its document title changes", () => {
  expect(simulate("edited-title").delivery).toBe("delivered_verified");
});
it("verifies replacement of a focused document selection", () => {
  const { text, result } = run("selected");
  expect(text).toBe("123456789012345🍀new");
  expect(result.delivery).toBe("delivered_verified");
});
it("sends Unicode to the exact window on an AX-less canvas and waits for visual readback", () => {
  expect(simulate("canvas")).toEqual({
    delivery: "delivered_unverified",
    chunks: ["123456789012345🍀", "new"],
  });
});

it.each(["address", "password", "unreadable-secret", "other-window", "partial", "changed"])(
  "refuses unsafe AX replacement (%s)",
  (scenario) => {
    expect(simulate(scenario, "replace-all")).toEqual({ delivery: "not_delivered", chunks: [] });
  },
);
it.each(["insert-at-caret", "append", "replace-all"])("checks AX readback for %s", (mode) => {
  expect(simulate("docs", mode)).toEqual({
    delivery: "delivered_verified",
    chunks: ["123456789012345🍀", "new"],
  });
});
it("names secure input as the reason when it refuses", () => {
  expect(run("secure-input", "append")).toMatchObject({
    result: { code: "protected_field", delivery: "not_delivered" },
    chunks: [],
  });
});
it("sends each line break alone, as a browser understands it", () => {
  expect(run("lines", "replace-all")).toMatchObject({
    result: { delivery: "delivered_verified" },
    chunks: ["bir", "\r", "\r", "iki"],
    text: "bir\n\niki",
  });
});
it("replaces paragraphs although Chrome leaves their break out of the selected text", () => {
  expect(run("paragraphs", "replace-all")).toMatchObject({
    result: { delivery: "delivered_verified" },
    text: "123456789012345🍀new",
  });
});
it("stops after a partial Unicode write and never treats opaque input as verified", () => {
  // The assistant must say that the position is unknown.
  expect(run("unreadable", "append").result).toMatchObject({
    ok: true,
    code: "append_position_unconfirmed",
  });
  expect(run("opaque", "append").result.code).toBeUndefined();
  // An editor that ignores Command+Down keeps its caret in the middle.
  expect(simulate("middle", "append")).toEqual({ delivery: "not_delivered", chunks: [] });
  expect(simulate("unreadable", "append").delivery).toBe("delivered_unverified");
  expect(simulate("wrong-place", "append").delivery).toBe("delivered_unverified");
  expect(simulate("middle").delivery).toBe("delivered_verified");
  expect(simulate("unreadable").delivery).toBe("delivered_verified");
  expect(simulate("rewrites").delivery).toBe("delivered_unverified");
  expect(simulate("takeover")).toEqual({
    delivery: "delivered_unverified",
    chunks: ["123456789012345🍀"],
  });
  expect(simulate("opaque").delivery).toBe("delivered_unverified");
});
it("appends before Word's one final paragraph mark and nowhere else", () => {
  const replaced = run("word-mark", "replace-all");
  expect(replaced.result.delivery).toBe("delivered_verified");
  expect(replaced.text).toBe("123456789012345🍀new\r");
  for (const scenario of ["word-two-marks", "word-text", "plain-newline"])
    expect(run(scenario, "replace-all").result).toMatchObject({
      code: "text_unconfirmed",
      delivery: "delivered_unverified",
    });
  const word = run("word-mark", "append");
  expect(word.result.delivery).toBe("delivered_verified");
  expect(word.text).toBe("original123456789012345🍀new\r");
  for (const scenario of ["word-two-marks", "word-text", "plain-newline"])
    expect(run(scenario, "append")).toMatchObject({
      result: { code: "caret_not_at_end", delivery: "not_delivered" },
      chunks: [],
    });
});
