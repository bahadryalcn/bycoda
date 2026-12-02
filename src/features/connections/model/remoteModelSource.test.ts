import { expect, it, vi } from "vitest";
import { buildRemoteModelSource } from "./remoteModelSource";

const build = (catalog: Parameters<typeof buildRemoteModelSource>[0]["catalog"]) =>
  buildRemoteModelSource({
    catalog,
    environmentId: "env",
    hostSession: undefined,
    descriptor: undefined,
    providers: ["claude", "codex"],
    refreshCatalog: vi.fn(),
  });

it("does not invent Host accounts while the catalog or its account lists are missing", () => {
  for (const catalog of [undefined, { models: {}, errors: {} } as never]) {
    const source = build(catalog);
    expect(source.accounts).toEqual({});
    expect(source.accountsKnown?.("claude")).toBe(false);
    expect(source.accountsKnown?.("codex")).toBe(false);
  }
});

it("reports only providers the Host listed accounts for as known", () => {
  const source = build({
    models: {},
    errors: {},
    accounts: { claude: [{ id: "a", label: "A" }] },
  } as never);
  expect(source.accounts).toEqual({ claude: [{ id: "a", label: "A" }] });
  expect(source.accountsKnown?.("claude")).toBe(true);
  expect(source.accountsKnown?.("codex")).toBe(false);
});

it("keeps the CLI profile usable when the Host provides no named accounts", () => {
  const cliProfile = { id: "default", label: "Host default" };
  const named = [{ id: "work", label: "Work", isDefault: true }];
  const source = build({
    models: {},
    errors: {},
    accounts: { claude: [cliProfile, ...named], codex: [cliProfile], grok: [] },
  });
  expect(source.accounts).toEqual({ claude: named, codex: [cliProfile], grok: [] });
});

it("keeps a ready CLI default when a named profile has unknown status", () => {
  const ready = { id: "default", label: "Host default", status: "ready" } as const;
  const unknown = { id: "work", label: "Work", status: "unknown" } as const;
  const source = build({
    models: {},
    errors: {},
    accounts: { claude: [ready, unknown] },
  });
  expect(source.accounts?.claude).toEqual([ready]);
});

it("keeps distinct owner-managed profiles alongside a named default", () => {
  const profiles = [
    { id: "default", label: "Personal", isDefault: false, status: "ready" },
    { id: "work", label: "Work", isDefault: true, status: "ready" },
  ] as const;
  const source = build({ models: {}, errors: {}, accounts: { claude: [...profiles] } });
  expect(source.accounts?.claude).toEqual(profiles);
});
