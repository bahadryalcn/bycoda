import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HostStore } from "../store";
import {
  providerDefaultAccounts,
  providerImplicitAccounts,
  parseProviderAccountStyles,
  saveProviderAccountStyles,
  readProviderAccountStyles,
  applyProviderAccountStyles,
} from "./provider-account-styles";
import { ModelsListResultSchema } from "../../src/shared/model/host-contracts/models";
import { distinctProviderAccounts } from "../../src/features/providers/model/providerAccountId";

it("drops invalid kinds, retaining valid names/colors and legacy records", () => {
  expect(
    parseProviderAccountStyles({
      codex: {
        a: { label: "Legacy", color: "coral" },
        b: { kind: "work" },
        c: { label: "Safe", kind: "admin" },
        d: { kind: null },
      },
    }),
  ).toEqual({
    codex: { a: { label: "Legacy", color: "coral" }, b: { kind: "work" }, c: { label: "Safe" } },
  });
});

it("carries only valid duplicate profile IDs through catalog metadata", () => {
  const styles = parseProviderAccountStyles({
    claude: {
      alias: { duplicateOf: "default" },
      invalid: { duplicateOf: "/tmp/profile" },
      self: { duplicateOf: "self" },
    },
  });
  expect(styles).toEqual({ claude: { alias: { duplicateOf: "default" } } });
  const accounts = applyProviderAccountStyles(
    { claude: [{ id: "alias", label: "Terminal" }] },
    styles,
  );
  expect(
    ModelsListResultSchema.parse({ models: {}, errors: {}, accounts }).accounts?.claude?.[0],
  ).toMatchObject({ duplicateOf: "default" });
});
it("persists kind across reopen, clears Automatic, and preserves other providers", async () => {
  const root = await mkdtemp(join(tmpdir(), "account-kind-"));
  let store = new HostStore(join(root, "host.db"));
  try {
    await saveProviderAccountStyles(store, {
      codex: { a: { label: "Legacy", color: "coral" } },
      claude: { b: { kind: "work" } },
    });
    await store.close();
    store = new HostStore(join(root, "host.db"));
    expect(await readProviderAccountStyles(store)).toEqual({
      codex: { a: { label: "Legacy", color: "coral" } },
      claude: { b: { kind: "work" } },
    });
    await saveProviderAccountStyles(store, {
      claude: { b: { label: "Automatic", derivedKind: "personal" } },
    });
    const styles = await readProviderAccountStyles(store);
    expect(styles.codex?.a).toEqual({ label: "Legacy", color: "coral" });
    expect(styles.claude?.b).toEqual({ label: "Automatic", derivedKind: "personal" });
    const accounts = applyProviderAccountStyles(
      { claude: [{ id: "b", label: "Old", kind: "work" as const }] },
      styles,
    );
    expect(accounts.claude[0]?.kind).toBeUndefined();
    expect(
      ModelsListResultSchema.parse({ models: {}, errors: {}, accounts }).accounts?.claude?.[0],
    ).toMatchObject({ derivedKind: "personal" });
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("carries default account identity through safe metadata", () => {
  const styles = parseProviderAccountStyles({
    codex: { work: { isDefault: true }, old: { isDefault: false }, invalid: { isDefault: "yes" } },
  });
  expect(providerDefaultAccounts(styles)).toEqual({
    claude: "default",
    codex: "work",
    grok: "default",
    antigravity: "default",
  });
  expect(styles.codex?.invalid).toBeUndefined();
  const catalog = applyProviderAccountStyles({ codex: [{ id: "work", label: "Work" }] }, styles);
  expect(
    ModelsListResultSchema.parse({ models: {}, errors: {}, accounts: catalog }).accounts?.codex?.[0]
      ?.isDefault,
  ).toBe(true);
});

it("names the account a helper without one means, and none when that is unclear", () => {
  const styles = (claude: Record<string, { isDefault: boolean }>) =>
    providerImplicitAccounts({ claude }).claude;
  expect(providerImplicitAccounts({})).toMatchObject({ claude: "default", codex: "default" });
  expect(styles({ default: { isDefault: false }, work: { isDefault: true } })).toBe("default");
  expect(styles({ work: { isDefault: true } })).toBe("work");
  expect(styles({ work: { isDefault: true }, home: { isDefault: false } })).toBeUndefined();
});

it("persists Shared kind and shared CLI provider styles through catalog metadata", () => {
  const styles = parseProviderAccountStyles({
    claude: { shared: { label: "Team", kind: "shared" } },
    antigravity: { default: { label: "Antigravity", kind: "personal", color: "green" } },
    opencode: { default: { label: "OpenCode", kind: "shared" } },
  });
  expect(styles.claude?.shared).toEqual({ label: "Team", kind: "shared" });
  expect(styles.antigravity?.default).toEqual({
    label: "Antigravity",
    kind: "personal",
    color: "green",
  });
  expect(styles.opencode?.default).toEqual({ label: "OpenCode", kind: "shared" });
  const accounts = applyProviderAccountStyles(
    {
      claude: [{ id: "shared", label: "Claude" }],
      antigravity: [{ id: "default", label: "Host default" }],
    },
    styles,
  );
  const parsed = ModelsListResultSchema.parse({ models: {}, errors: {}, accounts });
  expect(parsed.accounts?.claude?.[0]?.kind).toBe("shared");
  expect(parsed.accounts?.antigravity?.[0]?.kind).toBe("personal");
  expect(parsed.accounts?.opencode?.[0]?.kind).toBe("shared");
});

it("applies custom owner names to default and borrows duplicated account labels when default has no own style", () => {
  const styles = parseProviderAccountStyles({
    codex: { default: { label: "Personal", isDefault: true, color: "coral" } },
    grok: { default: { label: "Default account", isDefault: true } },
    claude: {
      "account-personal": { label: "Personal", isDefault: true, color: "teal" },
      "account-work": { label: "Work", isDefault: false },
    },
  });
  const accounts = applyProviderAccountStyles(
    {
      codex: [{ id: "default", label: "Host default", color: "#111" }],
      grok: [{ id: "default", label: "Host default", color: "#111" }],
      claude: [
        { id: "default", label: "Host default", color: "#111", duplicateOf: "account-personal" },
        { id: "account-personal", label: "Claude account 1", color: "#222" },
        { id: "account-work", label: "Claude account 2", color: "#333" },
      ],
    },
    styles,
  );
  expect(accounts.codex?.[0]?.label).toBe("Personal");
  expect(accounts.grok?.[0]?.label).toBe("Host default");
  expect(accounts.claude?.[0]?.label).toBe("Personal");
  expect(accounts.claude?.[0]?.color).toBe(accounts.claude?.[1]?.color);
});

it("preserves default label and color on shared CLI providers when style omits them", () => {
  const styles = parseProviderAccountStyles({
    opencode: { default: { kind: "personal" } },
    antigravity: { default: { label: "Custom Agy", kind: "work" } },
  });
  const accounts = applyProviderAccountStyles(
    {
      opencode: [{ id: "default", label: "OpenCode Go", color: "#6b7280" }],
      antigravity: [{ id: "default", label: "Antigravity", color: "#4285f4" }],
    },
    styles,
  );
  expect(accounts.opencode?.[0]).toEqual({
    id: "default",
    label: "OpenCode Go",
    color: "#6b7280",
    kind: "personal",
  });
  expect(accounts.antigravity?.[0]).toEqual({
    id: "default",
    label: "Custom Agy",
    color: "#4285f4",
    kind: "work",
  });
});

it("lists a leftover profile as a duplicate of the account the owner kept", () => {
  const catalog = {
    claude: [
      { id: "default", label: "Host default", duplicateOf: "account-old" },
      { id: "account-old", label: "Claude account 1" },
      { id: "account-personal", label: "Claude account 2", duplicateOf: "account-old" },
    ],
  };
  const styles = parseProviderAccountStyles({
    claude: { "account-personal": { label: "PERSONAL", isDefault: true } },
  });
  const claude = applyProviderAccountStyles(catalog, styles).claude;
  expect(claude.map(({ id, duplicateOf }) => [id, duplicateOf])).toEqual([
    ["default", "account-personal"],
    ["account-old", "account-personal"],
    ["account-personal", undefined],
  ]);
  expect(distinctProviderAccounts(claude).map(({ label }) => label)).toEqual(["PERSONAL"]);
});

it("never hides an account the owner kept, even with a shared sign-in", () => {
  const catalog = {
    claude: [
      { id: "account-a", label: "Claude account 1" },
      { id: "account-b", label: "Claude account 2", duplicateOf: "account-a" },
    ],
  };
  const styles = parseProviderAccountStyles({
    claude: { "account-a": { label: "A" }, "account-b": { label: "B" } },
  });
  expect(distinctProviderAccounts(applyProviderAccountStyles(catalog, styles).claude)).toHaveLength(
    2,
  );
});
