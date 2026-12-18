import { describe, expect, it } from "vitest";
import {
  MOBILE_PAIRING_MAX_BYTES,
  MOBILE_PAIRING_MAX_ROUTES,
  formatMobilePairingCode,
  parseMobilePairingCode,
  MobilePairingCodeError,
  type MobilePairingCode,
} from "./mobile-pairing";

const now = Date.now();
const code: MobilePairingCode = {
  kind: "bycoda.mobile-pairing",
  version: 1,
  endpoint: "https://desktop.example.ts.net",
  environmentId: "test-environment",
  name: "My computer",
  ticket: "A".repeat(43),
  expiresAt: new Date(now + 120_000).toISOString(),
};

describe("mobile pairing QR contract", () => {
  it("accepts private IPv4 only when its LAN key is pinned", () => {
    const lan = { ...code, endpoint: "http://192.168.1.20:3777", lanKey: "ab".repeat(32) };
    expect(parseMobilePairingCode(JSON.stringify(lan), now)).toEqual(lan);
    // This computer's tailnet address is private to the tailnet, so a keyed route may use it.
    const tailnet = { ...code, endpoint: "http://100.101.102.103:3777", lanKey: "ab".repeat(32) };
    expect(parseMobilePairingCode(JSON.stringify(tailnet), now)).toEqual(tailnet);
    for (const endpoint of [
      "http://8.8.8.8",
      "http://100.63.255.255",
      "http://100.128.0.1",
      "http://127.0.0.1",
      "http://private.local",
      "https://pc.example",
    ]) {
      expect(() => parseMobilePairingCode(JSON.stringify({ ...lan, endpoint }), now)).toThrow();
    }
    expect(() =>
      parseMobilePairingCode(JSON.stringify({ ...lan, lanKey: undefined }), now),
    ).toThrow();
    expect(() =>
      parseMobilePairingCode(JSON.stringify({ ...lan, lanKey: "00".repeat(32) }), now),
    ).toThrow();
  });
  it("round trips only the short-lived public endpoint and ticket", () => {
    expect(parseMobilePairingCode(formatMobilePairingCode(code), now)).toEqual(code);
    expect(formatMobilePairingCode(code)).not.toContain('"token"');
  });
  it.each([
    "http://127.0.0.1:3776",
    "http://desktop.example.ts.net",
    "https://user:password@desktop.example.ts.net",
    "https://desktop.example.ts.net/rpc",
    "https://desktop.example.ts.net/?token=secret",
    "https://desktop.example.ts.net/#secret",
  ])("rejects unsafe QR endpoint %s", (endpoint) => {
    expect(() => parseMobilePairingCode(JSON.stringify({ ...code, endpoint }), now)).toThrow(
      MobilePairingCodeError,
    );
  });
  it("preserves a dedicated HTTPS port", () => {
    expect(
      parseMobilePairingCode(
        JSON.stringify({
          ...code,
          endpoint: "https://desktop.example.ts.net:8443/",
        }),
        now,
      ).endpoint,
    ).toBe("https://desktop.example.ts.net:8443");
  });
  it("rejects expired and implausibly distant tickets", () => {
    expect(() =>
      parseMobilePairingCode(
        JSON.stringify({ ...code, expiresAt: new Date(now).toISOString() }),
        now,
      ),
    ).toThrow("expired");
    expect(() =>
      parseMobilePairingCode(
        JSON.stringify({
          ...code,
          expiresAt: new Date(now + 3600_000).toISOString(),
        }),
        now,
      ),
    ).toThrow("invalid");
  });
  it.each([
    null,
    [],
    {},
    { ...code, version: 2 },
    { ...code, ticket: "short" },
    { ...code, environmentId: "" },
  ])("rejects unsupported or malformed values", (value) => {
    expect(() => parseMobilePairingCode(JSON.stringify(value), now)).toThrow("invalid");
  });
  it("does not echo scanned secrets in failures and bounds input", () => {
    const secret = "sensitive-untrusted-content".repeat(200);
    try {
      parseMobilePairingCode(secret, now);
    } catch (error) {
      expect(String(error)).toBe("MobilePairingCodeError: invalid");
    }
  });
  it("parses and deduplicates optional private alternate routes", () => {
    const lanKey = "ab".repeat(32);
    const tailnetKey = "cd".repeat(32);
    const dual: MobilePairingCode = {
      ...code,
      endpoint: "http://192.168.1.20:3777/",
      lanKey,
      routes: [
        { endpoint: "http://192.168.1.20:3777", lanKey },
        { endpoint: "http://100.101.102.103:3778/", lanKey: tailnetKey },
        { endpoint: "http://100.101.102.103:3778", lanKey: tailnetKey },
      ],
    };
    const parsed = parseMobilePairingCode(JSON.stringify(dual), now);
    expect(parsed).toEqual({
      ...code,
      endpoint: "http://192.168.1.20:3777",
      lanKey,
      routes: [{ endpoint: "http://100.101.102.103:3778", lanKey: tailnetKey }],
    });
    expect(parseMobilePairingCode(formatMobilePairingCode(parsed), now)).toEqual(parsed);

    const primaryOnly = parseMobilePairingCode(
      JSON.stringify({
        ...code,
        endpoint: "http://192.168.1.20:3777",
        lanKey,
        routes: [{ endpoint: "http://192.168.1.20:3777/", lanKey }],
      }),
      now,
    );
    expect(primaryOnly.routes).toBeUndefined();
  });
  it("rejects invalid, insecure, or excessive optional routes", () => {
    const lanKey = "ab".repeat(32);
    for (const routes of [
      "not-an-array",
      [null],
      [[]],
      [{ endpoint: 42 }],
      [{ endpoint: "http://100.101.102.103:3778", lanKey: 123 }],
      Array.from({ length: MOBILE_PAIRING_MAX_ROUTES + 1 }, (_, index) => ({
        endpoint: `http://192.168.1.${20 + index}:3777`,
        lanKey,
      })),
    ]) {
      expect(() => parseMobilePairingCode(JSON.stringify({ ...code, routes }), now)).toThrow(
        "invalid",
      );
    }
    for (const routes of [
      [{ endpoint: "http://100.101.102.103:3778" }],
      [{ endpoint: "http://8.8.8.8:3778", lanKey }],
      [{ endpoint: "http://192.168.1.20:3777", lanKey: "00".repeat(32) }],
    ]) {
      expect(() => parseMobilePairingCode(JSON.stringify({ ...code, routes }), now)).toThrow(
        "insecure-endpoint",
      );
    }
  });
  it("trims surrounding whitespace before enforcing the byte limit", () => {
    const padded = `${" ".repeat(MOBILE_PAIRING_MAX_BYTES)}\n${JSON.stringify(code)}\t\n`;
    expect(padded.length).toBeGreaterThan(MOBILE_PAIRING_MAX_BYTES);
    expect(parseMobilePairingCode(padded, now)).toEqual(code);
  });
});
