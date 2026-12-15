import { expect, it } from "vitest";
import {
  MAX_APP_RESOURCE_BYTES,
  appResourceHtml,
  appResourceResult,
  appResourceUri,
  appToolResult,
  appUiUri,
  visibleToApp,
} from "./app-resource";

const uri = "ui://clerk/users.html";
const mimeType = "text/html;profile=mcp-app";

it("uses only UI resource declarations on the called tool", () => {
  expect(appResourceUri({ _meta: { ui: { resourceUri: uri } } })).toBe(uri);
  expect(appResourceUri({ _meta: { "ui/resourceUri": uri } })).toBe(uri);
  expect(appResourceUri({ _meta: { ui: { resourceUri: "file:///secrets" } } })).toBeUndefined();
  expect(appResourceUri({ ui: { resourceUri: uri } })).toBeUndefined();
});

it("rejects ASCII control characters and whitespace in UI resource URIs", () => {
  const read = (resourceUri: string) => appResourceUri({ _meta: { ui: { resourceUri } } });
  for (let code = 0; code <= 0x1f; code++) {
    expect(read(`${uri}${String.fromCharCode(code)}`)).toBeUndefined();
  }
  expect(read(`${uri}\u00a0`)).toBeUndefined();
  expect(read(`${uri}\u007f\u0085`)).toBe(`${uri}\u007f\u0085`);
});

it("uses the exact declared MCP App HTML resource and validates encoded HTML", () => {
  const read = (item: Record<string, unknown>) =>
    appResourceHtml(
      {
        contents: [
          { uri: "ui://other", mimeType, text: "wrong" },
          { uri, mimeType, ...item },
        ],
      },
      uri,
    );
  expect(read({ text: "<button>Open</button>" })).toBe("<button>Open</button>");
  expect(read({ blob: Buffer.from("<b>Üye</b>").toString("base64") })).toBe("<b>Üye</b>");
  expect(read({ mimeType: "text/html", text: "ordinary page" })).toBeUndefined();
  expect(read({ blob: "/w==" })).toBeUndefined();
  expect(read({ text: "\0" })).toBeUndefined();
});

it("lets an app see a tool unless its visibility leaves the app out", () => {
  expect(visibleToApp({ name: "plain" })).toBe(true);
  expect(visibleToApp({ _meta: { ui: { visibility: ["model", "app"] } } })).toBe(true);
  expect(visibleToApp({ _meta: { ui: { visibility: ["app"] } } })).toBe(true);
  expect(visibleToApp({ _meta: { ui: { visibility: ["model"] } } })).toBe(false);
  expect(visibleToApp({ _meta: { ui: { visibility: "app" } } })).toBe(false);
});

it("hands an app the capped result in the tools/call shape", () => {
  const image = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" as const };
  expect(
    appToolResult({
      text: "done",
      isError: true,
      truncated: false,
      omittedParts: 0,
      structuredContent: { rows: 1 },
      media: [
        {
          part: image,
          info: { index: 0, inline: true, type: "image", mimeType: image.mimeType, bytes: 8 },
        },
      ],
    }),
  ).toEqual({
    content: [{ type: "text", text: "done" }, image],
    structuredContent: { rows: 1 },
    isError: true,
  });
  expect(appToolResult({ text: "", isError: false, truncated: false, omittedParts: 0 })).toEqual({
    content: [],
  });
});

it("keeps only ui:// contents of a resource read and refuses an oversized one", () => {
  expect(
    appResourceResult({
      contents: [
        { uri, mimeType, text: "<b>view</b>", _meta: { ui: { csp: {} } }, extra: "dropped" },
        { uri: "file:///etc/passwd", text: "secret" },
        { uri: "ui://empty" },
        { uri: "ui://data", blob: "AA==" },
      ],
    }),
  ).toEqual({
    contents: [
      { uri, mimeType, text: "<b>view</b>", _meta: { ui: { csp: {} } } },
      { uri: "ui://data", blob: "AA==" },
    ],
  });
  expect(appResourceResult("not a reply")).toEqual({ contents: [] });
  expect(() =>
    appResourceResult({ contents: [{ uri, text: "x".repeat(MAX_APP_RESOURCE_BYTES) }] }),
  ).toThrow("too large");
  expect(appUiUri("ui://ok")).toBe("ui://ok");
  expect(appUiUri("https://example.test")).toBeUndefined();
});
