import { expect, it, vi } from "vitest";
import { newSession } from "../../sessions/public/session";
import { modelAccountIdentities } from "../../sessions/model/accountModelChoices";
import { PROVIDER_ACCOUNT_COLORS } from "../../providers/public/providerAccounts";
import { buildRemoteModelSource } from "./remoteModelSource";

type SourceInput = Parameters<typeof buildRemoteModelSource>[0];

const build = (catalog: SourceInput["catalog"], hostSession?: SourceInput["hostSession"]) =>
  buildRemoteModelSource({
    catalog,
    environmentId: "env",
    hostSession,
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
  // Named accounts keep the colours their owner picked on that Host.
  for (const { value } of PROVIDER_ACCOUNT_COLORS) {
    const { accounts } = build({
      models: {},
      errors: {},
      accounts: {
        claude: [
          { id: "personal", label: "Personal", color: value },
          { id: "work", label: "Work" },
        ],
      },
    });
    expect(modelAccountIdentities("claude", accounts!.claude!)[0]?.accountColor).toBe(value);
  }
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

it("hides unmanaged Host default when the default named account is signed out and only isDefault:false accounts remain", () => {
  const cli = { id: "default", label: "Host default", status: "ready" as const };
  const work = { id: "work", label: "Work", isDefault: false, status: "ready" as const };
  const source = build({
    models: {},
    errors: {},
    accounts: { claude: [cli, work] },
  });
  expect(source.accounts?.claude).toEqual([work]);
});

it.each(["ready", "unknown", "signed-out"] as const)(
  "keeps a %s legacy CLI profile only when it is ready and owns the provider thread",
  (status) => {
    const cli = { id: "default", label: "Host default", status };
    const named = [
      { id: "work", label: "Work", isDefault: true },
      { id: "personal", label: "Personal", isDefault: false },
    ];
    const catalog = {
      models: {},
      errors: {},
      accounts: { claude: [cli, ...named], codex: [cli, ...named] },
    };
    const session = {
      ...newSession("claude"),
      providerAccountId: undefined,
      providerSessionId: "legacy-thread",
    };
    const current = build(catalog, session);
    expect(current.accounts?.claude).toEqual(status === "ready" ? [cli, ...named] : named);
    expect(current.accounts?.codex).toEqual(named);
    expect(build(catalog, { ...session, providerAccountId: "work" }).accounts?.claude).toEqual(
      named,
    );
    expect(build(catalog, { ...session, providerSessionId: undefined }).accounts?.claude).toEqual(
      named,
    );
  },
);

it("forwards hostLabel onto the returned ModelSource", () => {
  const source = buildRemoteModelSource({
    catalog: undefined,
    environmentId: "env-prod",
    hostLabel: "prod-vps",
    hostSession: undefined,
    descriptor: undefined,
    providers: ["claude"],
    refreshCatalog: vi.fn(),
  });
  expect(source.id).toBe("remote:env-prod");
  expect(source.local).toBeUndefined();
  expect(source.label).toBe("prod-vps");
});

it("marks local sync Host sources as local", () => {
  const source = buildRemoteModelSource({
    catalog: undefined,
    environmentId: "env-local",
    hostLabel: "This computer (local sync)",
    local: true,
    hostSession: undefined,
    descriptor: undefined,
    providers: ["claude"],
    refreshCatalog: vi.fn(),
  });
  expect(source.id).toBe("remote:env-local");
  expect(source.local).toBe(true);
});

it("names a saved model readably while the Host catalog does not list it", () => {
  const source = build(undefined);
  expect(source.resolve("claude", "claude:fable-5-2").name).toBe("Fable 5.2");
  expect(source.resolve("claude", "claude:opus").name).toBe("Opus");
});
