import { refreshWithRefreshToken, type OAuthPlatformConfig } from "./oauth-platform";

export const pinterestOAuth: OAuthPlatformConfig = {
  platform: "pinterest",
  enabled: true,
  authorizeUrl: () => "https://www.pinterest.com/oauth/",
  tokenUrl: () => "https://api.pinterest.com/v5/oauth/token",
  scopeSeparator: ",",
  extraScopes: (_accountType, current) =>
    current.includes("user_accounts:read") ? [] : ["user_accounts:read"],
  clientIdParam: "client_id",
  tokenClientAuth: "basic",
  clientSecretRequired: true,
  pkce: false,
  // Pinterest rotates the 60-day refresh token with every refresh.
  refresh: (runtime, account, credential) =>
    refreshWithRefreshToken(pinterestOAuth, runtime, account, credential),
  async identity({ http, now }, { credential, scopes }) {
    if (!scopes.includes("user_accounts:read"))
      throw new Error("OAuth did not grant the profile permission.");
    const { value } = await http.request(
      "https://api.pinterest.com/v5/user_account",
      credential.accessToken,
    );
    credential.expiresAt ??= now() + 24 * 60 * 60_000;
    return {
      candidates: [{ id: String(value.id ?? ""), name: String(value.username ?? ""), credential }],
    };
  },
};
