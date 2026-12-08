import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deviceProofKeyFromSeed } from "../../src/integrations/device-proof";
import { completeProvenReplacement } from "../security/device-proof";
import { HostStore } from "../store";
import { parsePairCommand } from "./cli-pair";

const key = (fill: number) => deviceProofKeyFromSeed(new Uint8Array(32).fill(fill));
const parse = (...args: string[]) =>
  parsePairCommand(args, (name, fallback) => {
    const index = args.indexOf(`--${name}`);
    return index < 0 ? fallback : args[index + 1];
  });

const directories: string[] = [];
const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("pair command", () => {
  it("names the replaced key only together with a proof key", () => {
    const next = key(1).publicJwk.x;
    const earlier = key(2);
    expect(
      parse("--name", "Laptop", "--proof-key", next, "--replaces-key", earlier.publicJwk.x),
    ).toEqual({
      name: "Laptop",
      localDesktop: false,
      proofKey: { jkt: key(1).jkt, x: next },
      replacement: { jkt: earlier.jkt },
    });
    expect(() => parse("--replaces-key", earlier.publicJwk.x)).toThrow(
      "--replaces-key requires --proof-key",
    );
    expect(() => parse("--proof-key", next, "--replaces-key", "short")).toThrow(
      "--replaces-key must be a base64url Ed25519 public key (32 bytes)",
    );
    // Its own key is no earlier credential.
    expect(parse("--proof-key", next, "--replaces-key", next).replacement).toBeUndefined();
    expect(parse("--proof-key", next).replacement).toBeUndefined();
  });

  it("never makes the Host's own desktop credential a replacement", () => {
    const next = key(1).publicJwk.x;
    expect(() =>
      parse("--local-sync", "--proof-key", next, "--replaces-key", key(2).publicJwk.x),
    ).toThrow("--replaces-key cannot be used with --local-sync");
    expect(parse("--local-sync", "--proof-key", next)).toMatchObject({ localDesktop: true });
  });

  it("retires the earlier desktop credential on the first saved proof only", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-cli-pair-"));
    directories.push(directory);
    const store = new HostStore(join(directory, "host.db"));
    stores.push(store);
    await store.ready;
    const earlierKey = key(2);
    const nextKey = key(1);
    const owner = await store.issueDevice("Desktop", "desktop", true, {
      jkt: earlierKey.jkt,
      x: earlierKey.publicJwk.x,
    });
    const earlier = await store.issueDevice("bycoda on Box", "desktop", false, {
      jkt: earlierKey.jkt,
      x: earlierKey.publicJwk.x,
    });
    const pair = parse(
      "--name",
      "bycoda on Box",
      "--proof-key",
      nextKey.publicJwk.x,
      "--replaces-key",
      earlierKey.publicJwk.x,
    );
    const issued = await store.issueDevice(
      pair.name,
      "desktop",
      pair.localDesktop,
      pair.proofKey,
      pair.replacement,
    );
    const row = await store.db
      .prepare("SELECT replaces_jkt FROM devices WHERE id=?")
      .get(issued.id);
    expect(row?.replaces_jkt).toBe(earlierKey.jkt);
    const authority = (await store.deviceAuthority(issued.token))!;
    expect(authority.replacementPending).toBe(true);
    const complete = () => store.completeDeviceReplacement(issued.token);
    // The check the desktop runs before saving keeps the earlier credential.
    await completeProvenReplacement(authority, { ok: true, unsaved: true }, complete);
    expect(await store.authenticated(earlier.token)).toBe(true);
    // The first proof signed after saving retires it.
    await completeProvenReplacement(authority, { ok: true }, complete);
    expect(await store.authenticated(earlier.token)).toBe(false);
    expect((await store.deviceAuthority(issued.token))?.replacementPending).toBeUndefined();
    // The Host's own desktop credential shares the key but is never retired.
    expect(await store.authenticated(owner.token)).toBe(true);
    expect(await store.authenticated(issued.token)).toBe(true);
  });

  it("issues a local desktop credential that replaces nothing", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-cli-pair-"));
    directories.push(directory);
    const store = new HostStore(join(directory, "host.db"));
    stores.push(store);
    await store.ready;
    const pair = parse("--local-sync", "--proof-key", key(1).publicJwk.x);
    const issued = await store.issueDevice(
      pair.name,
      "desktop",
      pair.localDesktop,
      pair.proofKey,
      pair.replacement,
    );
    const row = await store.db
      .prepare("SELECT replaces_jkt, management FROM devices WHERE id=?")
      .get(issued.id);
    expect(row).toMatchObject({ replaces_jkt: null, management: 2 });
  });
});
