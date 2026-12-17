import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { HARNESSES } from "../../src/shared/model/harnessIdentity";
import {
  firstProviderOn,
  parseDisabledProviders,
  readDisabledProviders,
  saveDisabledProviders,
} from "./disabled-providers";

it("keeps only provider-shaped ids, once each", () => {
  expect(parseDisabledProviders(["opencode", "opencode", "pi", 3, "", "Bad Id", null])).toEqual([
    "opencode",
    "pi",
  ]);
  expect(parseDisabledProviders("opencode")).toEqual([]);
});

it("picks the first allowed provider that is not turned off", () => {
  const all = ["claude", "codex", "opencode"] as const;
  const text = (provider: string) => provider !== "codex";
  expect(firstProviderOn(all, undefined, text)).toBe("claude");
  expect(firstProviderOn(all, ["claude"], text)).toBe("opencode");
  expect(firstProviderOn(all, ["claude", "opencode"], text)).toBeUndefined();
});

it("accepts every provider id the desktop can turn off", () => {
  expect(parseDisabledProviders([...HARNESSES])).toEqual([...HARNESSES]);
});

it("distinguishes a list never published from an empty one and an invalid stored value", async () => {
  const root = await mkdtemp(join(tmpdir(), "disabled-providers-"));
  const store = new HostStore(join(root, "host.db"));
  try {
    await expect(readDisabledProviders(store)).resolves.toBeUndefined();
    await saveDisabledProviders(store, []);
    await expect(readDisabledProviders(store)).resolves.toEqual([]);
    await store.db
      .prepare("UPDATE host_settings SET value=? WHERE key=?")
      .run("{", "disabledProviders");
    await expect(readDisabledProviders(store)).rejects.toThrow(
      "Saved disabled-provider settings are invalid.",
    );
    await saveDisabledProviders(store, ["opencode"]);
    await expect(readDisabledProviders(store)).resolves.toEqual(["opencode"]);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("reads through readScope without taking the writer lock and tolerates a missing table", async () => {
  const scope = vi.fn();
  const readScope = vi.fn((fn: () => Promise<unknown>) => fn());
  const store = {
    ready: Promise.resolve(),
    db: {
      scope,
      readScope,
      prepare: () => ({
        get: async () => {
          throw new Error("no such table: host_settings");
        },
      }),
    },
  };
  await expect(readDisabledProviders(store as never)).resolves.toBeUndefined();
  expect(readScope).toHaveBeenCalledTimes(1);
  expect(scope).not.toHaveBeenCalled();
});
