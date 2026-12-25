import { expect, it } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { groupTurnItems } from "../../../features/sessions/model/transcriptActivity";
import {
  inlineVisualBaseCss,
  inlineVisualFillsFrame,
  inlineVisualFromResult,
  inlineVisualScheme,
  sandboxedInlineVisual,
} from "../../../features/sessions/model/inlineVisual";
import { applyHarnessEvent } from "./apply";

const snapshot = {
  version: 1,
  title: "Chart",
  height: 360,
  html: "<button onclick='this.textContent++'>0</button>",
};
const detail = JSON.stringify({ bycodaInlineVisual: snapshot });

it("shows a visual returned through conversation_tools_call outside the settled work fold", () => {
  const ref = { version: 2, id: "c".repeat(64), title: "Tabs", height: 683 };
  const event = {
    type: "tool.updated",
    callId: "visual",
    title: "MCP Tool conversation_tools_call",
    kind: "execute",
    status: "completed",
    detail: JSON.stringify({ bycodaInlineVisual: ref }),
  } as const;
  const apply = (patch: {
    title?: string;
    kind?: string;
    detail?: string;
    status?: string;
    detailTruncated?: boolean;
  }) => applyHarnessEvent(newSession("codex", "/tmp"), { ...event, ...patch });
  const session = apply({});
  expect(session.blocks[0].inlineVisual).toEqual(ref);
  expect(groupTurnItems(session.blocks, { settled: true })[0].type).toBe("block");
  expect(
    apply({
      title: "Call tool",
      status: "success",
      kind: "mcp__bycoda__conversation_tools_call",
      detail: JSON.stringify({ content: [{ type: "text", text: event.detail }] }),
    }).blocks[0].inlineVisual,
  ).toEqual(ref);
  for (const patch of [
    { title: "Read conversation_tools_call" },
    { status: "failed" },
    { status: "interrupted", title: "conversation_visuals_render" },
    { status: "running" },
    { detailTruncated: true },
    { detail },
    { detail: JSON.stringify({ isError: true, result: event.detail }) },
  ])
    expect(apply(patch).blocks[0].inlineVisual).toBeUndefined();
});

it("retains completed visuals as typed portable snapshots outside folded work and in persistence", () => {
  const session = applyHarnessEvent(newSession("codex", "/tmp"), {
    type: "tool.updated",
    callId: "visual",
    title: "conversation_visuals_render",
    status: "completed",
    detail,
  });
  expect(session.blocks[0].inlineVisual).toEqual(snapshot);
  expect(groupTurnItems(session.blocks, { settled: true })[0].type).toBe("block");
  expect(JSON.parse(JSON.stringify(session)).blocks[0].inlineVisual).toEqual(snapshot);
});

it("does not promote partial, failed, truncated or ordinary HTML output", () => {
  for (const patch of [
    { status: "running" },
    { status: "failed" },
    { status: "completed", detailTruncated: true },
    { status: "completed", detail: "<html>ordinary output</html>" },
    { status: "completed", detail: detail + "x".repeat(9000) },
  ]) {
    const session = applyHarnessEvent(newSession("codex", "/tmp"), {
      type: "tool.updated",
      callId: "visual",
      title: "conversation_visuals_render",
      detail,
      ...patch,
    });
    expect(session.blocks[0].inlineVisual).toBeUndefined();
  }
});

it("does not execute a snapshot-shaped JSON file returned by an ordinary read tool", () => {
  const session = applyHarnessEvent(newSession("codex", "/tmp"), {
    type: "tool.updated",
    callId: "read",
    title: "Read snapshot.json",
    status: "completed",
    detail,
  });
  expect(session.blocks[0].inlineVisual).toBeUndefined();
});

it("accepts provider MCP envelopes but rejects error wrappers and invalid metadata", () => {
  expect(
    inlineVisualFromResult(JSON.stringify({ content: [{ type: "text", text: detail }] })),
  ).toEqual(snapshot);
  expect(
    inlineVisualFromResult(JSON.stringify({ isError: true, bycodaInlineVisual: snapshot })),
  ).toBeUndefined();
  expect(
    inlineVisualFromResult(JSON.stringify({ bycodaInlineVisual: { ...snapshot, height: 100000 } })),
  ).toBeUndefined();
});

it("retains a stored visual reference and rejects references that could name a path", () => {
  const ref = {
    version: 2,
    id: "a".repeat(64),
    title: "Matrix crew",
    height: 1200,
  };
  const session = applyHarnessEvent(newSession("claude", "/tmp"), {
    type: "tool.updated",
    callId: "visual",
    title: "mcp__bycoda__conversation_visuals_render",
    status: "completed",
    detail: JSON.stringify({
      content: [{ type: "text", text: JSON.stringify({ bycodaInlineVisual: ref }) }],
    }),
  });
  expect(session.blocks[0].inlineVisual).toEqual(ref);
  for (const id of ["../secret", "A".repeat(64), "a".repeat(63)])
    expect(
      inlineVisualFromResult(JSON.stringify({ bycodaInlineVisual: { ...ref, id } })),
    ).toBeUndefined();
  expect(
    inlineVisualFromResult(JSON.stringify({ bycodaInlineVisual: { ...ref, height: 2001 } })),
  ).toBeUndefined();
});

it("recognizes a render call whose title is the friendly label and whose kind names the tool", () => {
  const ref = { version: 2, id: "b".repeat(64), title: "Tabs", height: 236 };
  const session = applyHarnessEvent(newSession("claude", "/tmp"), {
    type: "tool.updated",
    callId: "visual",
    title: "visuals render",
    kind: "mcp__bycoda-conversation__conversation_visuals_render",
    status: "completed",
    detail: JSON.stringify({ bycodaInlineVisual: ref }),
  });
  expect(session.blocks[0].inlineVisual).toEqual(ref);
});

it("keeps standards mode and lets theme values never escape the base sheet", () => {
  const page = sandboxedInlineVisual("<!DOCTYPE html><html><body>x</body></html>", true, {
    "--background": "red;}</style><script>alert(1)</script>",
    "--foreground": "rgb(1 2 3)",
  });
  expect(page.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(page).not.toContain("<!DOCTYPE html>");
  expect(page).not.toContain("alert(1)");
  expect(page).toContain("--foreground:rgb(1 2 3)");
});

it("gives controls the page font, which a browser would otherwise draw in its own", () => {
  expect(inlineVisualBaseCss(true)).toContain(":where(button,input,select,textarea){font:inherit}");
});

it("knows which pages take their height from the frame, so the card never chases them", () => {
  for (const page of [
    "<style>.stage{min-height:100vh}</style>",
    "<style>.stage{height:calc(80dvh - 10px)}</style>",
    "<style>html,body{margin:0;height:100%}</style>",
    "<style>p{color:red} body { min-height: 100% }</style>",
    '<body style="height:100%"><p>x</p></body>',
    "<script>canvas.height = window.innerHeight</script>",
  ])
    expect(inlineVisualFillsFrame(page), page).toBe(true);
  for (const page of [
    "<style>.bar i{height:100%}.chart{height:240px;width:50vw}</style>",
    "<style>tbody{height:100%}</style>",
    '<img src="data:image/png;base64,AA9vh+innerHeight/4vh">',
    "<p>Level 5 vh</p>",
  ])
    expect(inlineVisualFillsFrame(page), page).toBe(false);
});

it("reads a reported palette and treats an unusable one as no answer", () => {
  const theme = { "--background": "#000", "--card": "rgb(19 20 21)", "--unknown": "red" };
  expect(inlineVisualScheme({ dark: true, theme })).toEqual({
    dark: true,
    theme: { "--background": "#000", "--card": "rgb(19 20 21)" },
  });
  for (const value of [
    undefined,
    { dark: "yes", theme },
    { dark: true },
    { dark: true, theme: {} },
    { dark: true, theme: { "--background": "red;}</style>" } },
  ])
    expect(inlineVisualScheme(value)).toBeUndefined();
});

it("keeps the Hub's MCP app reference when the rest of the completed output was truncated", () => {
  const ref = { version: 2, id: "a".repeat(64), title: "Clerk · list_users", height: 240 };
  const event = {
    type: "tool.updated",
    callId: "clerk-users",
    title: "list_users",
    detail: `${JSON.stringify({ bycodaMcpApp: ref })}\n${"x".repeat(20_000)}`,
    detailTruncated: true,
  } as const;
  expect(
    applyHarnessEvent(newSession("codex", "/tmp"), { ...event, status: "completed" }).blocks[0]
      .inlineVisual,
  ).toEqual(ref);
  for (const status of ["running", "failed"])
    expect(
      applyHarnessEvent(newSession("codex", "/tmp"), { ...event, status }).blocks[0].inlineVisual,
    ).toBeUndefined();
});
