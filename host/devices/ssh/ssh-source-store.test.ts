import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../../store";
import { sshSourceIdFor } from "./ssh-endpoint";
import {
  MAX_SSH_SOURCES,
  readSshSources,
  removeSshSource,
  saveSshSource,
} from "./ssh-source-store";

const cleanups: (() => Promise<void>)[] = [];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "ssh-sources-"));
  const host = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("ssh source store", () => {
  it("starts empty and derives the id from the saved server", async () => {
    const host = store();
    expect(await readSshSources(host)).toEqual([]);
    const saved = await saveSshSource(host, "server-1", "  Studio Mac ");
    expect(saved).toEqual({
      id: sshSourceIdFor("server-1"),
      serverId: "server-1",
      name: "Studio Mac",
    });
    expect(await readSshSources(host)).toEqual([saved]);
  });

  it("renames a source instead of adding a second one", async () => {
    const host = store();
    await saveSshSource(host, "server-1", "Old");
    await saveSshSource(host, "server-1", "New");
    expect(await readSshSources(host)).toEqual([
      { id: sshSourceIdFor("server-1"), serverId: "server-1", name: "New" },
    ]);
  });

  it("keeps at most eight sources", async () => {
    const host = store();
    for (let index = 0; index < MAX_SSH_SOURCES; index++)
      await saveSshSource(host, `server-${index}`, `Mac ${index}`);
    await expect(saveSshSource(host, "server-extra", "Extra")).rejects.toThrow(
      /DEVICE_SSH_SOURCE_LIMIT/,
    );
    expect(await readSshSources(host)).toHaveLength(MAX_SSH_SOURCES);
    // An existing source can still be renamed at the limit.
    await expect(saveSshSource(host, "server-0", "Renamed")).resolves.toMatchObject({
      name: "Renamed",
    });
  });

  it("removes a source and reports whether it existed", async () => {
    const host = store();
    await saveSshSource(host, "server-1", "Mac");
    expect(await removeSshSource(host, sshSourceIdFor("server-1"))).toBe(true);
    expect(await removeSshSource(host, sshSourceIdFor("server-1"))).toBe(false);
    expect(await readSshSources(host)).toEqual([]);
  });

  it.each([
    ["empty server id", "", "Mac"],
    ["control characters in the server id", "a\nb", "Mac"],
    ["overlong server id", "x".repeat(201), "Mac"],
    ["blank name", "server-1", "   "],
    ["overlong name", "server-1", "n".repeat(81)],
    ["non-string name", "server-1", 42],
  ])("rejects %s", async (_label, serverId, name) => {
    await expect(saveSshSource(store(), serverId, name)).rejects.toThrow(/must be/);
  });

  it("rejects a malformed id on removal", async () => {
    await expect(removeSshSource(store(), "ssh:nope")).rejects.toThrow(/device source id/);
  });

  it("reads stored text that no longer parses as an empty list", async () => {
    const host = store();
    await host.ready;
    await host.db.scope(async () => {
      await host.db
        .prepare("INSERT INTO host_settings VALUES (?, ?)")
        .run("deviceSshSources", "{not json");
    });
    expect(await readSshSources(host)).toEqual([]);
    await expect(saveSshSource(host, "server-1", "Mac")).resolves.toMatchObject({ name: "Mac" });
  });

  it("drops stored rows whose id does not match their server", async () => {
    const host = store();
    await host.ready;
    await host.db.scope(async () => {
      await host.db.prepare("INSERT INTO host_settings VALUES (?, ?)").run(
        "deviceSshSources",
        JSON.stringify([
          { id: sshSourceIdFor("server-1"), serverId: "server-1", name: "Good" },
          { id: sshSourceIdFor("server-1"), serverId: "server-1", name: "Duplicate" },
          { id: "ssh:0000000000000000", serverId: "server-2", name: "Forged" },
          { serverId: "server-3", name: "No id" },
        ]),
      );
    });
    expect(await readSshSources(host)).toEqual([
      { id: sshSourceIdFor("server-1"), serverId: "server-1", name: "Good" },
    ]);
  });
});
