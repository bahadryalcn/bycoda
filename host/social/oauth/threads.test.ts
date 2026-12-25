import { describe, expect, it, vi } from "vitest";
import type { SocialAccount } from "../../../src/features/social/model/social";
import { SocialHttp } from "../../../src/integrations/social/adapter";
import type { OAuthRuntime } from "./oauth-platform";
import { threadsOAuth } from "./threads";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;
const SCOPES = ["threads_basic", "threads_content_publish"];
const config = {
  clientId: "client",
  clientSecret: "app-secret",
  redirectUri: "http://localhost/social/oauth/threads/callback",
  approved: true,
  graphVersion: "v25.0",
  linkedinVersion: "202609",
};
const account = { id: "a", platform: "threads", scopes: SCOPES } as unknown as SocialAccount;

function runtime(answers: Record<string, () => Response>) {
  const urls: URL[] = [];
  const fetcher = vi.fn(async (raw: string | URL | Request) => {
    const url = new URL(String(raw));
    urls.push(url);
    const answer = answers[url.pathname];
    if (!answer) throw new Error("Unexpected request");
    return answer();
  }) as unknown as typeof fetch;
  const value = { config, fetcher, now: () => NOW, http: new SocialHttp(fetcher, () => NOW) };
  return { urls, value: value as OAuthRuntime & { config: typeof config } };
}
const exchanged = () =>
  Response.json({ access_token: "long-lived", token_type: "bearer", expires_in: 5_184_000 });

describe("Threads OAuth", () => {
  it("exchanges the short token and reads the really granted permissions", async () => {
    const { value, urls } = runtime({
      "/access_token": exchanged,
      "/v1.0/debug_token": () =>
        Response.json({ data: { is_valid: true, scopes: ["threads_basic"] } }),
      "/v1.0/me": () => Response.json({ id: "17841400000000001", username: "bycoda" }),
    });
    const credential = { accessToken: "short", refreshToken: "unused" };
    const result = await threadsOAuth.identity(value, {
      credential,
      // The provider sends a number that JavaScript cannot hold exactly.
      token: JSON.parse('{"user_id":17841400000000001}'),
      scopes: SCOPES,
    });
    expect(urls[0]!.searchParams.get("grant_type")).toBe("th_exchange_token");
    // An account that is not a tester of the app may not inspect its own token.
    expect(Object.fromEntries(urls[1]!.searchParams)).toEqual({
      access_token: "TH|client|app-secret",
      input_token: "long-lived",
    });
    // Requested scopes are not evidence: publishing was not granted here.
    expect(result.scopes).toEqual(["threads_basic"]);
    expect(result.candidates).toEqual([
      {
        id: "17841400000000001",
        name: "bycoda",
        credential: { accessToken: "long-lived", expiresAt: NOW + 60 * DAY },
      },
    ]);
  });

  it("refuses another identity and an unreadable permission list", async () => {
    const answers = {
      "/access_token": exchanged,
      "/v1.0/debug_token": () => Response.json({ data: { is_valid: true, scopes: SCOPES } }),
      "/v1.0/me": () => Response.json({ id: "42", username: "other" }),
    };
    const identity = (list: Record<string, () => Response>) =>
      threadsOAuth.identity(runtime(list).value, {
        credential: { accessToken: "short" },
        token: { user_id: "41" } as never,
        scopes: SCOPES,
      });
    await expect(identity(answers)).rejects.toThrow("different Threads identity");
    await expect(
      identity({ ...answers, "/v1.0/debug_token": () => Response.json({ data: {} }) }),
    ).rejects.toThrow("permissions");
  });

  it("renews the long-lived token while it is valid", async () => {
    const { value, urls } = runtime({ "/refresh_access_token": exchanged });
    await expect(
      threadsOAuth.refresh!(value, account, { accessToken: "old", expiresAt: NOW + DAY }),
    ).resolves.toEqual({ accessToken: "long-lived", expiresAt: NOW + 60 * DAY });
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({
      grant_type: "th_refresh_token",
      access_token: "old",
    });
  });

  it("tells a revoked token from a temporary failure, without the token in the text", async () => {
    const refresh = (answer: () => Response, expiresAt = NOW + DAY) =>
      threadsOAuth.refresh!(runtime({ "/refresh_access_token": answer }).value, account, {
        accessToken: "old-token",
        expiresAt,
      }).catch((error: unknown) => error);
    const revoked = await refresh(() =>
      Response.json({ error: { code: 190, message: "old-token" } }, { status: 400 }),
    );
    expect(revoked).toMatchObject({ kind: "permanent" });
    expect(String(revoked)).not.toContain("old-token");
    expect(await refresh(() => new Response("", { status: 503 }))).toMatchObject({
      kind: "transient",
    });
    expect(await refresh(exchanged, NOW)).toMatchObject({ kind: "permanent" });
  });
});
