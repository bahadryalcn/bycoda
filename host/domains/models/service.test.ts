import { expect, it, vi } from "vitest";
import { createModelsService, type ModelsPorts } from "./service";
import type { HostDomainContext } from "../context";

function fixture() {
  let allowed = true;
  const context: HostDomainContext = { authorized: async () => allowed };
  const catalog = {
    models: {
      codex: [
        {
          id: "codex:özgün",
          name: "Özgün 😀",
          nativeId: "upstream",
          aliasTarget: "moving-target",
          provider: { id: "vendor", name: "Sağlayıcı" },
          settings: [
            {
              id: "custom",
              label: "Ayar",
              kind: "select",
              value: "yüksek",
              options: [{ value: "yüksek", label: "Yüksek" }],
              description: "Açıklama",
            },
          ],
          contextWindow: 128000,
        },
      ],
    },
    errors: { pi: "Yetki gerekli" },
    pending: ["pi"],
  };
  const ports = {
    providers: ["codex"],
    read: vi.fn(async () => catalog),
    accounts: vi.fn(async (): ReturnType<ModelsPorts["accounts"]> => ({
      codex: [
        { id: "default", label: "Host default" },
        { id: "account-test", label: "Account1" },
      ],
      claude: [{ id: "account-hidden", label: "Hidden" }],
    })),
  };
  return {
    context,
    catalog,
    ports,
    service: createModelsService(ports),
    revoke: () => {
      allowed = false;
    },
  };
}
it("preserves full discovery/custom settings and decorates only configured owner account metadata", async () => {
  const f = fixture();
  const result = await f.service.list(
    { projectId: "project", progressive: true, refresh: true },
    f.context,
  );
  expect(result).toEqual({
    ...f.catalog,
    accounts: { codex: await f.ports.accounts().then((value) => value.codex) },
  });
  expect(f.ports.read).toHaveBeenCalledExactlyOnceWith("project", true, true);
});
it("combines pending sign-in checks and model discovery only for progressive requests", async () => {
  const f = fixture();
  const service = createModelsService({
    ...f.ports,
    accounts: async (pending) => {
      pending?.("codex");
      pending?.("codex");
      return f.ports.accounts();
    },
  });
  expect((await service.list({ progressive: true }, f.context)).pending).toEqual(["pi", "codex"]);
  expect((await service.list({}, f.context)).pending).toEqual(["pi"]);
});

it("serves the catalog without models the desktop turned off", async () => {
  const f = fixture();
  const service = createModelsService({ ...f.ports, disabledModels: async () => ["codex:özgün"] });
  // The only model stays: a provider never loses its whole list.
  const result = await service.list({}, f.context);
  expect(result).toMatchObject({ models: { codex: [{ id: "codex:özgün" }] } });
  const two = {
    ...f.catalog,
    models: { codex: [...f.catalog.models.codex, { ...f.catalog.models.codex[0], id: "codex:b" }] },
  };
  const filtered = createModelsService({
    ...f.ports,
    read: vi.fn(async () => two),
    disabledModels: async () => ["codex:özgün"],
  });
  const out = await filtered.list({}, f.context);
  expect(out).toMatchObject({ models: { codex: [{ id: "codex:b" }] } });
});

it("serves a provider the desktop turned off with no models and no accounts", async () => {
  const f = fixture();
  const service = createModelsService({
    ...f.ports,
    providers: ["codex", "claude"],
    read: vi.fn(async () => ({
      ...f.catalog,
      models: { ...f.catalog.models, claude: [{ id: "claude:x", name: "X" }] },
    })),
    disabledProviders: async () => ["claude"],
  });
  const result = await service.list({}, f.context);
  expect(result.models).toMatchObject({ codex: [{ id: "codex:özgün" }], claude: [] });
  expect(result.accounts).toEqual({ codex: await f.ports.accounts().then((value) => value.codex) });
});
it("fails the list when the disabled-providers read fails instead of exposing them", async () => {
  const f = fixture();
  const service = createModelsService({
    ...f.ports,
    disabledProviders: async () => {
      throw new Error("provider settings read failed");
    },
  });
  await expect(service.list({}, f.context)).rejects.toThrow("provider settings read failed");
});
it("clears the default Codex catalog when only a separate account is signed in", async () => {
  const f = fixture();
  f.ports.accounts.mockResolvedValue({ codex: [{ id: "other", label: "Other account" }] });
  const result = await f.service.list({}, f.context);
  expect(result).toMatchObject({ models: { codex: [] }, accounts: { codex: [{ id: "other" }] } });
});
it("retains legacy non-string project and literal-true flags without weakening canonical params", async () => {
  const f = fixture(),
    raw = { projectId: 123, progressive: "true", refresh: true, unused: true };
  await f.service.list(raw, f.context, { legacy: true });
  expect(f.ports.read).toHaveBeenCalledExactlyOnceWith(123, false, true);
  await expect(f.service.list(raw, f.context)).rejects.toThrow();
});
it("fails the list when the disabled-models read fails instead of exposing disabled models", async () => {
  const f = fixture();
  const service = createModelsService({
    ...f.ports,
    disabledModels: async () => {
      throw new Error("settings read failed");
    },
  });
  await expect(service.list({}, f.context)).rejects.toThrow("settings read failed");
});
it("keeps every model when the owner published an empty disabled list", async () => {
  const f = fixture();
  const service = createModelsService({ ...f.ports, disabledModels: async () => [] });
  const result = await service.list({}, f.context);
  expect(result).toMatchObject({ models: { codex: [{ id: "codex:özgün" }] } });
});
it("keeps every model when the disabled list was never published", async () => {
  const f = fixture();
  const service = createModelsService({ ...f.ports, disabledModels: async () => undefined });
  const result = await service.list({}, f.context);
  expect(result).toMatchObject({ models: { codex: [{ id: "codex:özgün" }] } });
});
it("rejects a non-owner before inventory and rechecks revocation after catalog IO", async () => {
  const f = fixture();
  await expect(f.service.list({}, { authorized: async () => false })).rejects.toThrow("revoked");
  expect(f.ports.accounts).not.toHaveBeenCalled();
  f.ports.read.mockImplementation(async () => {
    f.revoke();
    return f.catalog;
  });
  await expect(f.service.list({}, f.context)).rejects.toThrow("revoked");
});
it("rechecks grant after account IO before launching provider discovery", async () => {
  const f = fixture();
  f.ports.accounts.mockImplementation(async () => {
    f.revoke();
    return {};
  });
  await expect(f.service.list({}, f.context)).rejects.toThrow("revoked");
  expect(f.ports.read).not.toHaveBeenCalled();
});

it("reads disabled model and provider preferences concurrently with catalog discovery", async () => {
  const f = fixture();
  const catalogRead = Promise.withResolvers<typeof f.catalog>();
  let disabledModelsStarted = false;
  let disabledProvidersStarted = false;
  const service = createModelsService({
    ...f.ports,
    read: vi.fn(() => catalogRead.promise),
    disabledModels: vi.fn(async () => {
      disabledModelsStarted = true;
      return [];
    }),
    disabledProviders: vi.fn(async () => {
      disabledProvidersStarted = true;
      return [];
    }),
  });
  const listing = service.list({}, f.context);
  await vi.waitFor(() => {
    expect(disabledModelsStarted).toBe(true);
    expect(disabledProvidersStarted).toBe(true);
  });
  catalogRead.resolve(f.catalog);
  await expect(listing).resolves.toMatchObject({ models: f.catalog.models });
});

it("adds transport limits only for a caller that asks, because installed clients refuse the key", async () => {
  const f = fixture();
  const limits = { antigravity: { plan: "No plan here.", newSessionMode: "auto" as const } };
  const service = createModelsService({ ...f.ports, transportLimits: () => limits });
  expect(await service.list({}, f.context)).not.toHaveProperty("transportLimits");
  expect(await service.list({ transportLimits: true }, f.context)).toMatchObject({
    transportLimits: limits,
  });
});
