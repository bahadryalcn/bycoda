import { expect, it } from "vitest";
import { appResourceHtml, appResourceUri } from "./app-resource";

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
