import { HARNESS_TITLE } from "../../../src/shared/model/harnessIdentity";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import { configureChildBackend } from "../../../src/integrations/harness/core/child";
import { HARNESSES } from "../../../src/features/sessions/model/session";
import {
  setHarnessAvailability,
  markHarnessAvailabilityProbed,
  markHarnessAvailabilitySettled,
} from "../../../src/integrations/harness/core/availabilityState";
import { getHarnessUpdateSnapshot } from "../../../src/features/providers/model/harnessUpdateActions";
import { setHarnessModels } from "../../../src/features/sessions/model/models";

const enabled = new URLSearchParams(location.search).has("providersFixture");
const worstIdentities = new URLSearchParams(location.search).has("providerIdentityStress");
const quotaStress = new URLSearchParams(location.search).has("providerQuotaFixture");
const legacyPlanKind = new URLSearchParams(location.search).has("legacyPlanKind");
const versions: Record<string, string> = {
  claude: "2.1.12",
  codex: "0.94.0",
  cursor: "1.2.4",
  grok: "0.3.0",
  opencode: "1.3.2",
  pi: "0.51.0",
};
const accounts = {
  claude: [
    {
      id: "default",
      provider: "claude",
      label: "Personal",
      kind: "personal",
      color: "purple",
      isDefault: true,
    },
    {
      id: "account-work",
      provider: "claude",
      label: "Engineering workspace",
      kind: "work",
      color: "teal",
    },
    {
      id: "account-old",
      provider: "claude",
      label: "Previous workspace",
      kind: "work",
      color: "amber",
    },
  ],
  codex: [
    {
      id: "default",
      provider: "codex",
      label: "Personal",
      kind: "personal",
      color: "blue",
      isDefault: true,
    },
  ],
};

/** `helperAccounts`: two Claude accounts, neither the original one, and helpers saved without one. */
function seedHelperAccounts() {
  const claude = [
    { id: "account-studio", provider: "claude", label: "Studio", color: "purple", isDefault: true },
    { id: "account-shop", provider: "claude", label: "Shop", color: "teal" },
  ];
  const models = (harness: "claude" | "antigravity", names: string[]) =>
    setHarnessModels(
      harness,
      names.map((name) => ({
        id: `${harness}:${name.toLowerCase().replaceAll(/[ .]/g, "-")}`,
        harness,
        name,
        settings: [
          {
            id: "effort",
            label: "Effort",
            kind: "select" as const,
            value: "medium",
            options: ["Low", "Medium", "High", "Max"].map((label) => ({
              value: label.toLowerCase(),
              label,
            })),
          },
        ],
      })),
    );
  models("claude", ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
  models("antigravity", ["Gemini 4 Hydrogen"]);
  const save = (key: string, value: unknown) =>
    localStorage.setItem(`bycoda.${key}`, JSON.stringify(value));
  save("providerAccounts.v2", { claude, codex: accounts.codex });
  save("lastModel", { harness: "claude", model: "claude:opus-5-5" });
  save("hiddenPickerProviders", ["opencode", "pi"]);
  save("projectGroups", [{ id: "shop", name: "Shop projects", collapsed: false }]);
  save("providerSessionDefaults.v1", {
    antigravity: {
      extras: {
        crossAdvisor: JSON.stringify({ harness: "claude", model: "claude:opus-5-5" }),
        crossSubagents: JSON.stringify([
          { harness: "codex", model: "codex:gpt-6.1-terra" },
          ...(new URLSearchParams(location.search).has("manyHelpers")
            ? ["6.1-sol", "6-astra", "6-sol", "6-luna", "5.6-sol", "5.6-terra", "5.6-luna"].map(
                (id) => ({ harness: "codex", model: `codex:gpt-${id}` }),
              )
            : []),
          { harness: "claude", model: "claude:sonnet-5-5" },
          { harness: "claude", model: "claude:haiku-5-5" },
        ]),
      },
    },
  });
}

/** Explicit opt-in synthetic state. Mutates this fixture bundle's memory only. */
export function seedProvidersFixture() {
  if (!enabled) return;
  if (worstIdentities) {
    accounts.codex[0].label = "Aleksandra Wiśniewska-Kowalczyk · Araştırma 🧑🏽‍💻";
    accounts.claude[0].label = "Aleksandra Wiśniewska-Kowalczyk · Araştırma 🧑🏽‍💻";
  }
  if (new URLSearchParams(location.search).has("emptyProvider")) accounts.codex.length = 0;
  // The CLI's own profile without a chosen name: the Defaults card marks it "Default".
  if (new URLSearchParams(location.search).has("genericAccount"))
    accounts.codex[0].label = "Default account";
  if (new URLSearchParams(location.search).has("namedLikeProvider"))
    accounts.codex[0].label = HARNESS_TITLE.codex;
  if (new URLSearchParams(location.search).has("longNames")) {
    HARNESS_TITLE.codex = "Codex with a very long provider display name";
    accounts.codex[0].label = "Personal account with a very long display name";
  }
  registerBuiltinHarnesses();
  // Synthetic Host catalog for the supplied Providers screen, isolated to this fixture.
  setHarnessModels(
    "codex",
    [
      "GPT-6.1-Sol",
      "GPT-6-Astra",
      "GPT-6.1 Terra",
      "GPT-6-Sol",
      "GPT-6-Luna",
      "GPT-5.6-Sol",
      "GPT-5.6-Terra",
      "GPT-5.6-Luna",
    ].map((name) => ({
      id: `codex:${name.toLowerCase().replaceAll(" ", "-")}`,
      harness: "codex",
      name,
    })),
  );
  if (new URLSearchParams(location.search).has("openCodePricing")) {
    setHarnessModels("opencode", [
      { id: "opencode:opencode/big-pickle", harness: "opencode", name: "Big Pickle", free: true },
      { id: "opencode:opencode/beam-free", harness: "opencode", name: "Beam", free: true },
      {
        id: "opencode:opencode/deepseek-v4.1-flash",
        harness: "opencode",
        name: "DeepSeek V4.1 Flash",
      },
    ]);
  }
  configureChildBackend({
    invoke: async <T>(command: string, args: Record<string, unknown> = {}) => {
      const value = providersFixtureCommand(command, args);
      if (value === undefined)
        throw new Error(`Unavailable in Providers screenshot backend: ${command}`);
      return (await value) as T;
    },
    listen: async () => () => {},
  });
  const stored = legacyPlanKind
    ? {
        claude: accounts.claude.map((account) =>
          account.id === "account-work" ? { ...account, kind: undefined } : account,
        ),
        codex: accounts.codex.map((account) => ({ ...account, label: "Studio", kind: undefined })),
      }
    : accounts;
  if (new URLSearchParams(location.search).has("agyAccounts")) {
    Object.assign(stored, {
      antigravity: [
        { id: "default", provider: "antigravity", label: "Personal Google", kind: "personal" },
        {
          id: "account-studio",
          provider: "antigravity",
          label: "Studio Google",
          kind: "work",
          isDefault: true,
        },
      ],
    });
  }
  localStorage.setItem("bycoda.providerAccounts.v2", JSON.stringify(stored));
  localStorage.setItem(
    "bycoda.lastModel",
    JSON.stringify({ harness: "codex", model: "codex:gpt-5.3-codex" }),
  );
  localStorage.setItem(
    "bycoda.defaultModels",
    JSON.stringify({ global: { harness: "codex", model: "codex:gpt-5.3-codex" } }),
  );
  if (new URLSearchParams(location.search).has("helperAccounts")) seedHelperAccounts();
  setHarnessAvailability(
    Object.fromEntries(
      HARNESSES.map((id) => [id, id in versions || id === "antigravity"]),
    ) as Record<(typeof HARNESSES)[number], boolean>,
  );
  markHarnessAvailabilityProbed();
  markHarnessAvailabilitySettled();
  getHarnessUpdateSnapshot().checks = Object.entries(versions).map(([harness, installed]) => ({
    harness: harness as (typeof HARNESSES)[number],
    installed,
    latest: harness === "codex" ? "0.95.0" : installed,
    status: harness === "codex" ? "behind" : "current",
  }));
}

const researchProfile = (args: Record<string, unknown>) => ({
  id: "terminal-research",
  provider: String(args.provider),
  label: "International research and development workspace 🧑🏽‍💻",
  path: "C:\\Users\\Aleksandra.Wisniewska-Kowalczyk\\AppData\\Local\\Northwind Industries Holdings\\research-and-development\\claude-work-profile",
});

/** Unknown commands still fail closed in the parent fixture. */
export function providersFixtureCommand(command: string, args: Record<string, unknown>): unknown {
  if (!enabled) return undefined;
  if (worstIdentities && command === "provider_terminal_profiles") return [researchProfile(args)];
  if (worstIdentities && command === "provider_terminal_profile_connect")
    return researchProfile(args);
  if (command === "provider_account_list" || command === "provider_accounts")
    return Object.values(accounts).flat();
  if (command === "provider_account_identity")
    return args.accountId === "account-old"
      ? null
      : {
          email: worstIdentities
            ? "bartholomew.fitzgerald@northwind-industries-holdings.example.com"
            : `${args.accountId}@example.test`,
          name: "Fixture owner",
          organization:
            args.accountId === "account-work" ? "Engineering" : "Fixture owner's Organization",
          plan: worstIdentities
            ? "Enterprise Research and Development Workspace"
            : legacyPlanKind && args.provider === "claude" && args.accountId === "account-work"
              ? "Team"
              : "Pro",
        };
  if (command.startsWith("fetch_claude_usage"))
    return args.accountId === "account-old"
      ? { status: "unavailable", error: "Claude not signed in" }
      : {
          status: "ok",
          body: JSON.stringify({
            five_hour: { utilization: 14, resets_at: new Date(Date.now() + 7200000).toISOString() },
            seven_day: {
              utilization: quotaStress ? (args.accountId === "account-work" ? 92 : 100) : 32,
              resets_at: new Date(
                Date.now() + (quotaStress ? 40_950_000 : 172800000),
              ).toISOString(),
            },
          }),
        };
  if (command === "harness_management_grant") return { token: "fixture", routeId: "fixture-route" };
  if (command === "harness_exec") {
    const provider = String(args.binaryProvider);
    if (provider === "pi" && sessionStorage.getItem("fixture-check-pending") === "1")
      return new Promise(() => {});
    return `${provider === "codex" ? "codex-cli" : provider} ${versions[provider] ?? "1.0.0"}`;
  }
  if (command === "harness_latest_version")
    return args.provider === "codex" ? "0.95.0" : (versions[String(args.provider)] ?? "1.0.0");
  if (command === "home_dir") return "/fixture/home";
  if (command === "harness_spawn") throw new Error("Codex not signed in");
  if (command === "plugin:path|resolve_directory") return "/fixture/home";
  if (command.startsWith("harness_resolve_")) {
    const provider = command.slice("harness_resolve_".length);
    if (!(provider in versions) && provider !== "antigravity")
      throw new Error("Fixture CLI is not installed on this host or is missing from its PATH.");
    return { path: `/fixture/bin/${provider}` };
  }
  return undefined;
}
