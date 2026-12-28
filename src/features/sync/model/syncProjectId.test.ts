import { describe, expect, it } from "vitest";
import {
  canonicalHostPath,
  folderName,
  hostProjectId,
  hostSessionId,
  isLocationProjectId,
  isSessionSyncId,
  machineProjectId,
  machineProjectIdPrefix,
} from "./syncProjectId";
import { SYNC_MAX_ID_LENGTH } from "./syncProtocol";

describe("canonicalHostPath", () => {
  it("lower-cases Windows drive paths and uses forward slashes", () => {
    expect(canonicalHostPath("G:\\Projects\\Acme\\WEB APPS\\web-portal")).toBe(
      "g:/projects/acme/web apps/web-portal",
    );
    expect(canonicalHostPath("G:/Projects/Acme/WEB APPS/web-portal/")).toBe(
      "g:/projects/acme/web apps/web-portal",
    );
    expect(canonicalHostPath("C:\\")).toBe("c:");
  });

  it("keeps the case of every other path", () => {
    expect(canonicalHostPath("/Users/Me/Projects/Bycoda/")).toBe("/Users/Me/Projects/Bycoda");
    expect(canonicalHostPath("//Server/Share/App")).toBe("//Server/Share/App");
    expect(canonicalHostPath("/")).toBe("/");
  });
});

describe("project ids", () => {
  it("name the host and the canonical path", () => {
    expect(hostProjectId("env-w", "G:\\X\\App")).toBe("loc:env-w:g:/x/app");
    expect(hostProjectId("env-w", "G:/x/app/")).toBe(hostProjectId("env-w", "G:\\X\\App"));
    expect(hostProjectId("env-m", "/Users/me/App")).toBe("loc:env-m:/Users/me/App");
    expect(hostProjectId("env-m", "/Users/me/app")).not.toBe(
      hostProjectId("env-m", "/Users/me/App"),
    );
    expect(hostProjectId("env-w", "/Users/me/App")).not.toBe(
      hostProjectId("env-m", "/Users/me/App"),
    );
  });

  it("fall back to the desktop's machine id when it has no host", () => {
    expect(machineProjectId("m1", "/code/app")).toBe("loc:machine:m1:/code/app");
    expect(machineProjectId("m1", "/code/app").startsWith(machineProjectIdPrefix("m1"))).toBe(true);
  });

  it("tell location ids from older ones", () => {
    expect(isLocationProjectId("loc:env:/x")).toBe(true);
    expect(isLocationProjectId("name:app")).toBe(false);
  });

  it("show a folder by its name", () => {
    expect(folderName("G:\\Projects\\App\\")).toBe("App");
    expect(folderName("/Users/me/Site")).toBe("Site");
  });

  it("shortens a long path to a fixed hash, so every version names the folder alike", () => {
    expect(hostProjectId("env-w", `/srv/${"a".repeat(200)}`)).toBe(
      "loc:env-w:hash:dee877d1f987abf072abd10027254b5bfe7252fbf189203a1f84fdb23f10cd8e",
    );
  });

  it("compacts paths over 200 chars deterministically while keeping loc: and machine prefixes", () => {
    const deepWindows = `G:\\Projects\\${"nested-segment\\".repeat(18)}app`;
    const deepWindowsSlash = `g:/projects/${"nested-segment/".repeat(18)}app/`;
    const id = hostProjectId("env-12345678-1234-1234-1234-1234567890ab", deepWindows);
    expect(id.length).toBeLessThanOrEqual(SYNC_MAX_ID_LENGTH);
    expect(isLocationProjectId(id)).toBe(true);
    expect(id).toBe(hostProjectId("env-12345678-1234-1234-1234-1234567890ab", deepWindowsSlash));
    expect(id).not.toBe(
      hostProjectId("env-12345678-1234-1234-1234-1234567890ab", `${deepWindows}-other`),
    );

    const posixA = `/Users/me/${"deep-folder/".repeat(18)}App`;
    const posixB = `/Users/me/${"deep-folder/".repeat(18)}app`;
    expect(hostProjectId("env-mac", posixA)).not.toBe(hostProjectId("env-mac", posixB));

    const machineId = machineProjectId("machine-1", posixA);
    expect(machineId.length).toBeLessThanOrEqual(SYNC_MAX_ID_LENGTH);
    expect(machineId.startsWith(machineProjectIdPrefix("machine-1"))).toBe(true);
  });

  it("keys synced sessions by owning Host and session id, compacting over 200 chars", () => {
    const id = hostSessionId("env-w", "sess-123");
    expect(id).toBe("sess:env-w:sess-123");
    expect(isSessionSyncId(id)).toBe(true);
    expect(isSessionSyncId("loc:env-w:/a")).toBe(false);
    expect(hostSessionId("env-w", "sess-123")).not.toBe(hostSessionId("env-m", "sess-123"));

    const longSession = hostSessionId("env-w", "s".repeat(250));
    expect(longSession.length).toBeLessThanOrEqual(SYNC_MAX_ID_LENGTH);
    expect(isSessionSyncId(longSession)).toBe(true);
    expect(longSession).toBe(hostSessionId("env-w", "s".repeat(250)));
  });
});
