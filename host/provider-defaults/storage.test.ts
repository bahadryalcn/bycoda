import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HostStore } from "../store";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
} from "../../src/shared/model/host-contracts/provider-defaults";
import { readProviderDefaults, saveProviderDefaults } from "./storage";

it("stores this machine's provider defaults with a version a save must name", async () => {
  const root = await mkdtemp(join(tmpdir(), "provider-defaults-"));
  const store = new HostStore(join(root, "host.db"));
  try {
    await expect(readProviderDefaults(store)).resolves.toEqual({
      version: 0,
      document: EMPTY_MACHINE_PROVIDER_DEFAULTS,
    });
    const document = {
      ...EMPTY_MACHINE_PROVIDER_DEFAULTS,
      defaultModels: { codex: "codex:gpt-6.1-sol" },
      projects: { "g:/projects/app": { defaultHarness: "codex" } },
    };
    const saved = await saveProviderDefaults(store, document, 0, "desktop:a");
    expect(saved).toEqual({ version: 1, document, savedBy: "desktop:a" });
    await expect(readProviderDefaults(store)).resolves.toEqual(saved);
    // A device that read version 0 cannot overwrite what another saved since.
    await expect(
      saveProviderDefaults(store, EMPTY_MACHINE_PROVIDER_DEFAULTS, 0, "phone:b"),
    ).rejects.toMatchObject({ code: PROVIDER_DEFAULTS_CONFLICT_CODE });
    // A damaged row reads as empty instead of failing every new conversation.
    await store.db
      .prepare("UPDATE host_settings SET value=? WHERE key=?")
      .run("{", "providerDefaults");
    await expect(readProviderDefaults(store)).resolves.toMatchObject({ version: 0 });
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});
