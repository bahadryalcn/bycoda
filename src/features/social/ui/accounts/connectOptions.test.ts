import { describe, expect, it } from "vitest";
import type { SocialAccount } from "../../model/social";
import {
  connectionMethods,
  defaultConnectionMethod,
  hostConnection,
  newAccountName,
  organizationIdOf,
  unfinishedAccount,
} from "./connectOptions";

describe("connection options", () => {
  it("defaults to the official API where the platform has one (owner D7)", () => {
    expect(defaultConnectionMethod("x")).toBe("browser");
    expect(defaultConnectionMethod("youtube")).toBe("api");
  });

  it("uses a token for WhatsApp and Telegram and offers the browser after it", () => {
    expect(connectionMethods("whatsapp")).toEqual(["token", "browser"]);
    expect(defaultConnectionMethod("telegram")).toBe("token");
  });

  it("maps methods to the Host connection values", () => {
    expect(hostConnection("x", "api")).toBe("oauth");
    expect(hostConnection("x", "browser")).toBe("browser");
    expect(hostConnection("whatsapp", "token")).toBe("token");
  });

  it("names new accounts after the platform and keeps the names apart", () => {
    expect(newAccountName("instagram", [])).toBe("Instagram");
    expect(newAccountName("instagram", [{ name: "Instagram" }, { name: "Instagram 2" }])).toBe(
      "Instagram 3",
    );
  });

  it("uses an unfinished record again, never one that belongs to a platform identity", () => {
    const saved = {
      id: "a1",
      platform: "x",
      platformId: "",
      accountType: "member",
      connection: "browser",
      connected: false,
    } as unknown as SocialAccount;
    const wanted = { platform: "x", accountType: "member", connection: "browser" } as const;
    expect(unfinishedAccount([saved], wanted)?.id).toBe("a1");
    expect(unfinishedAccount([saved], { ...wanted, connection: "oauth" })).toBeUndefined();
    expect(unfinishedAccount([{ ...saved, platformId: "x-1" }], wanted)).toBeUndefined();
    expect(unfinishedAccount([{ ...saved, connected: true }], wanted)).toBeUndefined();
  });

  it("reads the numeric organization ID back from a LinkedIn identity only", () => {
    expect(organizationIdOf({ platform: "linkedin", platformId: "urn:li:organization:123" })).toBe(
      "123",
    );
    expect(organizationIdOf({ platform: "linkedin", platformId: "urn:li:person:abc" })).toBe("");
  });
});
