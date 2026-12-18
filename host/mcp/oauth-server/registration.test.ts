import { describe, expect, it } from "vitest";
import { validMcpScopes } from "../mcp-tokens";
import { consentPage } from "./page";
import { clientDisplayName, parseClientRegistration, validRedirectUri } from "./registration";
import {
  grantScopesOf,
  OAUTH_SCOPES,
  parseScopeParameter,
  protectedResourceMetadataUrl,
  resourcePath,
  scopesForResource,
} from "./scopes";

describe("redirect URI validation", () => {
  it.each([
    "https://client.example/callback",
    "https://client.example:8443/cb?x=1",
    "http://127.0.0.1:53682/callback",
    "http://localhost:3000/cb",
    "http://[::1]:9000/cb",
    "http://127.0.0.1/cb",
  ])("accepts %s", (uri) => expect(validRedirectUri(uri)).toBe(true));

  it.each([
    "http://client.example/callback",
    "http://192.168.1.5:3000/cb",
    "https://client.example/cb#fragment",
    "https://client.example/cb#",
    "https://user:pass@client.example/cb",
    "https://user@client.example/cb",
    "myapp://callback",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "not a url",
    "",
    `https://client.example/${"a".repeat(2100)}`,
  ])("refuses %s", (uri) => expect(validRedirectUri(uri)).toBe(false));
});

describe("client registration", () => {
  it("keeps only public-client metadata and caps redirect URIs", () => {
    const ok = parseClientRegistration({
      redirect_uris: ["http://127.0.0.1:1/cb"],
      client_name: "  Claude\u0000 Code‮  ",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "conversation:read offline_access",
      logo_uri: "https://ignored.example/logo.png",
    });
    expect(ok).toEqual({
      value: {
        redirectUris: ["http://127.0.0.1:1/cb"],
        name: "Claude Code",
        scopes: ["conversation:read"],
      },
    });
    const six = Array.from({ length: 6 }, (_, index) => `http://127.0.0.1:${index + 1}/cb`);
    expect(parseClientRegistration({ redirect_uris: six })).toMatchObject({
      error: "invalid_redirect_uri",
    });
    expect(parseClientRegistration({ redirect_uris: [] })).toMatchObject({
      error: "invalid_redirect_uri",
    });
    expect(
      parseClientRegistration({ redirect_uris: ["https://a.example/cb", "https://a.example/cb"] }),
    ).toMatchObject({ error: "invalid_redirect_uri" });
    expect(parseClientRegistration({ redirect_uris: ["myapp://cb"] })).toMatchObject({
      error: "invalid_redirect_uri",
    });
  });

  it.each([
    { token_endpoint_auth_method: "client_secret_basic" },
    { grant_types: ["client_credentials"] },
    { grant_types: ["refresh_token"] },
    { response_types: ["token"] },
    { client_name: 42 },
    { scope: "admin" },
  ])("refuses confidential or unsupported metadata %j", (patch) =>
    expect(
      parseClientRegistration({ redirect_uris: ["https://a.example/cb"], ...patch }),
    ).toMatchObject({ error: "invalid_client_metadata" }),
  );

  it("treats the client name as bounded display text", () => {
    expect(clientDisplayName("x".repeat(500))).toHaveLength(100);
    expect(clientDisplayName("\n\t ")).toBeUndefined();
    expect(clientDisplayName(undefined)).toBeUndefined();
  });
});

describe("scopes and resources", () => {
  it("maps every OAuth scope onto a valid grant", () => {
    expect(grantScopesOf([...OAUTH_SCOPES])).toEqual({
      conversation: ["read", "write"],
      "runtime-logs": ["read"],
      social: ["read", "write"],
      hub: ["read"],
    });
    for (const scope of OAUTH_SCOPES) expect(validMcpScopes(grantScopesOf([scope]))).toBe(true);
    expect(parseScopeParameter("hub:read conversation:read")).toEqual([
      "conversation:read",
      "hub:read",
    ]);
    expect(parseScopeParameter("conversation:read conversation:read")).toBeUndefined();
    expect(parseScopeParameter("runtime-logs:write")).toBeUndefined();
  });

  it("binds group resources to their own scopes and metadata", () => {
    expect(resourcePath("/mcp")).toBe("/mcp");
    expect(resourcePath("/mcp/byfuse")).toBe("/mcp/byfuse");
    expect(resourcePath("/mcp/social")).toBe("/mcp/social");
    expect(resourcePath("/mcp/ext/github")).toBeUndefined();
    expect(resourcePath("/mcp/")).toBeUndefined();
    expect(scopesForResource("/mcp/byfuse")).toEqual(["hub:read"]);
    expect(scopesForResource("/mcp/conversation")).toEqual([
      "conversation:read",
      "conversation:write",
      "hub:read",
    ]);
    expect(scopesForResource("/mcp/runtime-logs")).toEqual(["runtime-logs:read"]);
    expect(protectedResourceMetadataUrl("http://127.0.0.1:9", "/mcp/social")).toBe(
      "http://127.0.0.1:9/.well-known/oauth-protected-resource/mcp/social",
    );
  });
});

it("escapes client text on the consent page and keeps the script closed", () => {
  const html = consentPage({
    consentId: "id",
    browserNonce: "nonce</script><script>alert(1)</script>",
    code: "ABC234",
    clientName: '<img src=x onerror="alert(1)">',
    redirectHost: "127.0.0.1:5000",
    scopes: ["conversation:read"],
    acceptLanguage: "en-US",
    nonce: "n",
  });
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(html).not.toMatch(/<button|<form/);
  expect(
    consentPage({
      consentId: "id",
      browserNonce: "n",
      code: "ABC234",
      clientName: undefined,
      redirectHost: "h",
      scopes: ["hub:read"],
      acceptLanguage: "tr-TR",
      nonce: "n",
    }),
  ).toContain("MCP sunucuları: Okuma");
});
