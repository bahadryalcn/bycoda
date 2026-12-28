import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import { discoverEmailSettings } from "./discoverEmailSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

it("sends only the normalized domain to the directory and keeps manual setup available offline", async () => {
  const settings = {
    imapHost: "imap.example.org",
    imapPort: 993,
    smtpHost: "smtp.example.org",
    smtpPort: 587,
    smtpSecurity: "starttls",
  };
  vi.mocked(invoke).mockResolvedValueOnce(settings).mockRejectedValueOnce(new Error("offline"));
  expect(await discoverEmailSettings("  owner+private@Example.ORG ")).toEqual(settings);
  expect(invoke).toHaveBeenCalledWith("messaging_discover_email_settings", {
    domain: "example.org",
  });
  expect(await discoverEmailSettings("owner@example.org")).toBeNull();
});

it("does not look up incomplete addresses or paths", async () => {
  vi.mocked(invoke).mockClear();
  for (const address of ["@example.org", "owner", "a@b@example.org", "a@example.org/path"]) {
    expect(await discoverEmailSettings(address)).toBeNull();
  }
  expect(invoke).not.toHaveBeenCalled();
});
