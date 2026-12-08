import { describe, expect, it } from "vitest";
import {
  classifyConnectRoute,
  CONNECT_SCHEME_PREFIX,
  decodeConnectScheme,
  encodeConnectScheme,
  type ConnectSchemePayload,
} from "./connectScheme";

const validCaPin = `sha256/${"A".repeat(43)}=`;

const payload: ConnectSchemePayload = {
  v: 1,
  name: "Bahadır’ın MacBook’u 東京 💻",
  environmentId: "macbook-environment",
  ticket: "ticket_A-1234567890",
  caPin: validCaPin,
  routes: [
    { url: "https://192.168.1.5:443", kind: "lan", fingerprint: "AB".repeat(32) },
    { url: "https://my-machine.tail123.ts.net", kind: "tailscale", fingerprint: "A".repeat(43) },
    { url: "http://[::1]:5173", kind: "lan" },
  ],
};

describe("Bycoda connection links", () => {
  it("round-trips Unicode, multiple routes and SHA-256 fingerprints in an unpadded link", () => {
    const link = encodeConnectScheme(payload);
    expect(link.startsWith(CONNECT_SCHEME_PREFIX)).toBe(true);
    expect(link.slice(CONNECT_SCHEME_PREFIX.length)).toMatch(/^[\w-]+$/);
    expect(decodeConnectScheme(` \n${link}\t `)).toEqual({ ok: true, payload });
  });

  it.each([
    ["https://10.0.0.1", "lan"],
    ["https://172.16.0.1", "lan"],
    ["https://172.32.0.1", "url"],
    ["https://192.168.2.5", "lan"],
    ["https://169.254.10.20", "lan"],
    ["https://[fe80::1]", "lan"],
    ["http://localhost:4000", "lan"],
    ["https://100.64.0.1", "tailscale"],
    ["https://100.127.255.254", "tailscale"],
    ["https://100.128.0.1", "url"],
    ["https://mac.example.ts.net", "tailscale"],
    ["https://x.trycloudflare.com", "tunnel"],
    ["https://x.cfargotunnel.com", "tunnel"],
    ["https://x.ngrok-free.app", "tunnel"],
    ["https://x.ngrok.io", "tunnel"],
    ["https://x.trycloudflare.com.example.org", "url"],
    ["https://example.org", "url"],
  ])("classifies %s as %s", (url, kind) => {
    expect(classifyConnectRoute(url)).toBe(kind);
  });

  it.each([
    "https://connect/v1/AAAA",
    "bycoda://connect/v2/AAAA",
    CONNECT_SCHEME_PREFIX,
    `${CONNECT_SCHEME_PREFIX}AA==`,
    `${CONNECT_SCHEME_PREFIX}AA`,
    `${CONNECT_SCHEME_PREFIX}_w`,
  ])("rejects malformed links (%s)", (link) => {
    expect(decodeConnectScheme(link).ok).toBe(false);
  });

  it.each([
    "not a URL",
    "https://",
    "https:///example.com",
    "http://192.168.1.4:3000",
    "http://example.com",
    "http://localhost.example.com",
    "https://user:password@example.com",
    "https://@example.com",
    "ftp://example.com",
    "file:///etc/hosts",
  ])("rejects invalid or disallowed route URLs (%s)", (url) => {
    expect(
      decodeConnectScheme(encodeConnectScheme({ ...payload, routes: [{ url, kind: "url" }] })).ok,
    ).toBe(false);
  });

  it.each<Partial<ConnectSchemePayload>>([
    { name: "  " },
    { name: "a".repeat(121) },
    { environmentId: "" },
    { environmentId: "a".repeat(129) },
    { ticket: "short" },
    { ticket: "a".repeat(16) + "=" },
    { ticket: "a".repeat(129) },
    { routes: [] },
    {
      routes: Array<ConnectSchemePayload["routes"][number]>(7).fill({
        url: "https://example.com",
        kind: "url",
      }),
    },
    { routes: [{ url: "https://example.com", kind: "url", fingerprint: "bad" }] },
  ])("rejects invalid payload fields (%j)", (fields) => {
    expect(decodeConnectScheme(encodeConnectScheme({ ...payload, ...fields })).ok).toBe(false);
  });

  it("rejects schema extensions and unsupported route kinds", () => {
    const extended = { ...payload, extra: true };
    const unsupported = { ...payload, routes: [{ url: "https://example.com", kind: "ssh" }] };
    expect(decodeConnectScheme(encodeConnectScheme(extended)).ok).toBe(false);
    expect(decodeConnectScheme(encodeConnectScheme(unsupported as ConnectSchemePayload)).ok).toBe(
      false,
    );
  });

  it("accepts loopback HTTP across the IPv4 block and rejects oversized links", () => {
    const loopback = encodeConnectScheme({
      ...payload,
      routes: [
        { url: "http://127.20.4.9:3000", kind: "lan" },
        { url: "http://localhost.:3000", kind: "lan" },
        { url: "https://example.com", kind: "url", fingerprint: `${"A".repeat(43)}=` },
      ],
    });
    expect(decodeConnectScheme(loopback).ok).toBe(true);
    const oversized = encodeConnectScheme({
      ...payload,
      routes: [{ url: `https://example.com/${"a".repeat(4096)}`, kind: "url" }],
    });
    expect(decodeConnectScheme(oversized)).toEqual({
      ok: false,
      error: "Connection link is too long.",
    });
  });

  it("checks expiration against the supplied clock and rejects invalid calendar dates", () => {
    const expiresAt = "2026-12-08T12:00:00.000+03:00";
    const expiring = { ...payload, expiresAt };
    const link = encodeConnectScheme(expiring);
    expect(decodeConnectScheme(link)).toEqual({ ok: true, payload: expiring });
    expect(decodeConnectScheme(link, Date.parse(expiresAt) - 1).ok).toBe(true);
    expect(decodeConnectScheme(link, new Date(expiresAt))).toEqual({
      ok: false,
      error: "Connection link has expired.",
    });
    const malformed = encodeConnectScheme({ ...payload, expiresAt: "2026-02-30T12:00:00Z" });
    expect(decodeConnectScheme(malformed).ok).toBe(false);
  });

  it("round-trips LAN and Tailscale private IP routes when a valid caPin is present", () => {
    const direct: ConnectSchemePayload = {
      v: 1,
      name: "Studio",
      environmentId: "studio-env",
      ticket: "ticket_B-1234567890",
      caPin: validCaPin,
      routes: [
        { url: "https://192.168.1.10:3778", kind: "lan" },
        { url: "https://100.64.1.2:3778", kind: "tailscale" },
      ],
    };
    const link = encodeConnectScheme(direct);
    expect(decodeConnectScheme(link)).toEqual({ ok: true, payload: direct });
  });

  it.each([
    "https://10.0.0.5:3778",
    "https://172.16.4.2:3778",
    "https://192.168.1.10:3778",
    "https://100.64.1.2:3778",
    "https://100.127.255.254:3778",
  ])("rejects private LAN or Tailscale IP route (%s) without caPin", (url) => {
    const withoutPin: ConnectSchemePayload = {
      v: 1,
      name: "Studio",
      environmentId: "studio-env",
      ticket: "ticket_B-1234567890",
      routes: [{ url, kind: url.includes("100.") ? "tailscale" : "lan" }],
    };
    expect(decodeConnectScheme(encodeConnectScheme(withoutPin))).toEqual({
      ok: false,
      error: "Private network connection links require a Host certificate pin.",
    });
  });

  it.each([
    "sha256/short",
    "sha256/" + "A".repeat(45),
    "md5/" + "A".repeat(44),
    "sha256/" + "A".repeat(42) + "-=",
    "",
  ])("rejects malformed caPin (%s)", (caPin) => {
    const badPin: ConnectSchemePayload = {
      ...payload,
      caPin,
    };
    expect(decodeConnectScheme(encodeConnectScheme(badPin)).ok).toBe(false);
  });

  it("accepts public-only routes without caPin and rejects plain http on Tailscale IPs", () => {
    const publicOnly: ConnectSchemePayload = {
      v: 1,
      name: "Studio",
      environmentId: "studio-env",
      ticket: "ticket_B-1234567890",
      routes: [
        { url: "https://studio.trycloudflare.com", kind: "tunnel" },
        { url: "https://studio.tailnet.ts.net", kind: "tailscale" },
      ],
    };
    expect(decodeConnectScheme(encodeConnectScheme(publicOnly))).toEqual({
      ok: true,
      payload: publicOnly,
    });
    const plainTailscale: ConnectSchemePayload = {
      ...publicOnly,
      caPin: validCaPin,
      routes: [{ url: "http://100.64.1.2:3778", kind: "tailscale" }],
    };
    expect(decodeConnectScheme(encodeConnectScheme(plainTailscale)).ok).toBe(false);
  });
});
