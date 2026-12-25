import { expect, it, vi } from "vitest";
import type { SocialAccount } from "../../../src/features/social/model/social";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import type { OAuthRuntime } from "./oauth-platform";
import { pinterestOAuth } from "./pinterest";

const NOW = 1_800_000_000_000;
const config = {
  clientId: "client",
  clientSecret: "app-secret",
  redirectUri: "http://localhost/social/oauth/pinterest/callback",
  approved: true,
  graphVersion: "v25.0",
  linkedinVersion: "202609",
};
const account = { id: "a", platform: "pinterest", scopes: [] } as unknown as SocialAccount;

function runtime(answer: () => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(raw), init });
    return answer();
  }) as unknown as typeof fetch;
  const value = { config, fetcher, now: () => NOW, http: new SocialHttp(fetcher, () => NOW) };
  return { calls, value: value as OAuthRuntime & { config: typeof config } };
}

it("names the account and needs the profile permission for it", async () => {
  const { value, calls } = runtime(() =>
    Response.json({ id: "549755885175", username: "bycoda", account_type: "BUSINESS" }),
  );
  const granted = {
    credential: { accessToken: "token", refreshToken: "refresh", expiresAt: NOW + 1000 },
    token: {} as never,
    scopes: ["user_accounts:read", "pins:write"],
  };
  const { candidates } = await pinterestOAuth.identity(value, granted);
  expect(candidates).toEqual([
    { id: "549755885175", name: "bycoda", credential: granted.credential },
  ]);
  expect(calls[0]!.url).toBe("https://api.pinterest.com/v5/user_account");
  await expect(
    pinterestOAuth.identity(value, { ...granted, scopes: ["pins:write"] }),
  ).rejects.toThrow("profile permission");
});

it("keeps the rotated refresh token", async () => {
  const { value, calls } = runtime(() =>
    Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 2_592_000 }),
  );
  await expect(
    pinterestOAuth.refresh!(value, account, { accessToken: "old", refreshToken: "refresh" }),
  ).resolves.toMatchObject({
    accessToken: "new",
    refreshToken: "rotated",
    expiresAt: NOW + 2_592_000_000,
  });
  const headers = new Headers(calls[0]!.init?.headers);
  expect(headers.get("authorization")).toBe(
    `Basic ${Buffer.from("client:app-secret").toString("base64")}`,
  );
  expect(String(calls[0]!.init?.body)).not.toContain("app-secret");
});
