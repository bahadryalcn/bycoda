import { VisualCaller } from "./visual-callers";
import { useState } from "react";
import { UsageOverview } from "../../../src/features/usage/ui/UsageOverview";
import { saveDecorativeMotionEnabled } from "../../../src/features/settings/model/decorativeMotion";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { UsageBudgets } from "../../../src/features/usage/ui/UsageBudgets";
import { setLocalHostMachine } from "../../../src/features/connections/model/localHostState";
import { UsagePage } from "../../../src/features/usage/ui/UsagePage";
import { UsageFooter } from "../../../src/app/shell/UsageFooter";
import { resetSessionsStore } from "../../../src/features/sessions/model/sessionsStore";
import { newSession } from "../../../src/features/sessions/model/session";
import { idleRateLimits } from "../../../src/features/providers/model/rateLimits";
import { setCachedRateLimits } from "../../../src/features/providers/model/rateLimitsCache";
import { setProviderAccountColor } from "../../../src/features/providers/model/providerAccounts";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { setLanguagePreference } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";
import "../../../src/features/settings/ui/BycodaSettings.css";

// Isolated browser storage and synthetic IPC. This fixture cannot reach the owner host.
const cwd = "C:/fixture/app";
const params = new URLSearchParams(location.search);
const stress = params.get("stress") === "1";
const quotaFetches: string[] = [];
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const grokLimits = {
  ...idleRateLimits("grok"),
  weekly: { usedPercent: 19, windowMinutes: 10_080, resetsAt: Date.now() + 86_400_000 },
  updatedAt: Date.now(),
  status: "ok" as const,
};
setCachedRateLimits("grok", "default", grokLimits);
queryClient.setQueryData(["rate-limits", "grok", "default"], grokLimits);
if (params.get("visualCaller") === "grok") {
  const pending = { ...idleRateLimits("grok"), status: "fetching" as const };
  setCachedRateLimits("grok", "default", pending);
  queryClient.setQueryData(["rate-limits", "grok", "default"], pending);
}
localStorage.setItem("bycoda.recentProjects", JSON.stringify([{ path: cwd, openedAt: 1 }]));
localStorage.setItem(
  "bycoda.projectGroups",
  JSON.stringify([{ id: "workspace", name: "Fixture workspace", collapsed: false }]),
);
localStorage.setItem(
  "bycoda.projectGroupAssignments",
  JSON.stringify({ "c:/fixture/app": "workspace" }),
);
localStorage.setItem(
  "bycoda.providerAccounts.v2",
  JSON.stringify({
    codex: [{ id: "default", label: "Fixture account", color: "blue" }],
    claude:
      params.get("page") === "1"
        ? [
            { id: "default", label: "Personal", color: "orange" },
            { id: "work", label: "Work", color: "pink" },
            ...(stress
              ? [{ id: "shared", label: "Shared engineering account", color: "teal" }]
              : []),
          ]
        : [],
  }),
);
// The local Host keeps quota history; the fixture answers its read from the query cache.
queryClient.setQueryData(
  ["usage-quota-history"],
  stress
    ? ["codex:default", "claude:default", "claude:work", "claude:shared"].flatMap(
        (account, accountIndex) =>
          Array.from({ length: 21 }, (_, index) => ({
            account,
            at: Date.now() - (21 - index) * 8 * 3_600_000,
            kind: "session",
            used: (index * 7 + accountIndex * 19) % 100,
            minutes: 300,
            resetsAt: null,
          })),
      )
    : [],
);
const session = {
  ...newSession("codex"),
  id: "fixture-session",
  cwd,
  title: "Fixture session",
  blocks: [
    {
      id: "u",
      role: "user" as const,
      text: "Synthetic turn",
      startedAt: Date.now() - 60_000,
      turnMetrics: { inputTokens: 1000, outputTokens: 200 },
    },
  ],
};
resetSessionsStore([session]);
setCachedRateLimits("codex", "default", {
  ...idleRateLimits("codex"),
  status: "ok",
  updatedAt: Date.now(),
  session: { usedPercent: 32, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 },
  weekly: { usedPercent: 60, windowMinutes: 10_080, resetsAt: Date.now() + 86_400_000 },
});
let usageMultiplier = 1;
if (params.get("page") === "1") {
  setCachedRateLimits("claude", "default", {
    ...idleRateLimits("claude"),
    status: "ok",
    updatedAt: Date.now(),
    session: { usedPercent: 9, windowMinutes: 300, resetsAt: Date.now() + 3_000_000 },
    weekly: { usedPercent: 82, windowMinutes: 10_080, resetsAt: Date.now() + 260_000_000 },
  });
  setCachedRateLimits("claude", "work", {
    ...idleRateLimits("claude"),
    status: "error",
    error: stress
      ? "Claude usage will update when this account is used again. Previous limits remain visible."
      : "Work: Claude sign-in expired",
    ...(stress
      ? {
          updatedAt: Date.now() - 54 * 60_000,
          session: { usedPercent: 61, windowMinutes: 300, resetsAt: Date.now() },
          weekly: { usedPercent: 15, windowMinutes: 10_080, resetsAt: Date.now() + 86_400_000 },
        }
      : {}),
  });
  if (params.has("signed-out")) {
    setCachedRateLimits("claude", "work", {
      ...idleRateLimits("claude"),
      status: "unavailable",
      reason: "signedOut",
      error: "Claude not signed in on this computer",
      updatedAt: Date.now(),
    });
  }
  if (stress)
    setCachedRateLimits("claude", "shared", {
      ...idleRateLimits("claude"),
      status: "ok",
      updatedAt: Date.now() - 27 * 60_000,
      weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: Date.now() + 260_000_000 },
    });
}
let holdUsageVisualReads = params.has("visual-hold");
// `machines=1`: one other machine answers `usage.rows.read`, a second one is unreachable.
const machinesFixture = params.get("machines") === "1";
const fixtureMachines = [
  {
    id: "m-local",
    name: "This computer",
    localHost: true,
    endpoint: "http://127.0.0.1:9999",
    environmentId: "env-local",
  },
  { id: "m-office", name: "Office PC", endpoint: "", environmentId: "env-office" },
  { id: "m-lab", name: "Lab server", endpoint: "", environmentId: "env-lab" },
];
// The page reads recorded turns from this computer's Host, which `usage.turns.read` stands in for.
setLocalHostMachine(fixtureMachines[0]);
// `ledger=1`: the Host ledger answers for providers that log tokens, one without a price and one that only reports time.
const ledgerModels = [
  ["claude", "claude:opus", 24_000],
  ["claude", "claude-opus-5-6", 60_000],
  ["codex", "codex:gpt-6.3-astra", 18_000],
  ["antigravity", "gemini-4-neon", 30_000],
  ["antigravity", "gemini-flash-worker-agy", 9_000],
  ["grok", "grok-4.7-build", 12_000],
  ["cursor", "cursor:auto", 0],
] as const;
function ledgerAnswer({ sinceMs, untilMs = Date.now() }: { sinceMs: number; untilMs?: number }) {
  const today = new Date().setHours(0, 0, 0, 0);
  const rollups = Array.from({ length: 20 }, (_, day) => day).flatMap((day) =>
    [9, 9.25, 9.5, 9.75, 15].flatMap((hour, step) =>
      ledgerModels.map(([provider, model, scale], index) => ({
        slot: (today - (day + 1) * 86_400_000 + hour * 3_600_000) / 1000,
        provider,
        accountId: "default",
        accountLabel: "Default",
        accountKind: "personal",
        model,
        project: index % 2 ? cwd : "C:/fixture/portal",
        actorKind: "main",
        input: scale,
        output: scale / 4,
        cacheRead: scale * (4 + ((day + step) % 3)),
        cacheWrite5m: 0,
        cacheWrite1h: 0,
        durationMs: 240_000,
        turns: 2,
        meteredTurns: scale ? 2 : 0,
      })),
    ),
  );
  return {
    environmentId: "env-local",
    sampledAt: Date.now(),
    sinceMs,
    untilMs,
    rollups: rollups.filter((row) => row.slot * 1000 >= sinceMs && row.slot * 1000 < untilMs),
    sessions: [],
    coverage: { truncatedRollups: false, truncatedSessions: false, refreshing: false },
  };
}
mockIPC((command, args) => {
  if (params.get("ledger") === "1" && command === "remote_request") {
    const request = args as { method: string; params: { sinceMs: number; untilMs?: number } };
    if (request.method === "usage.ledger.query") return ledgerAnswer(request.params);
  }
  const turnsRead =
    command === "remote_request" && (args as { method?: string }).method === "usage.turns.read";
  if (machinesFixture && command === "remote_machines") return fixtureMachines;
  if (machinesFixture && command === "remote_request") {
    const request = args as { machineId: string; method: string; params: { sinceMs: number } };
    if (request.machineId === "m-lab") throw new Error("Lab server is offline");
    if (request.machineId === "m-office" && request.method === "usage.rows.read")
      return {
        environmentId: "env-office",
        sampledAt: Date.now(),
        sinceMs: request.params.sinceMs,
        accounts: [
          {
            provider: "claude",
            accountId: "default",
            label: "Host default",
            rows: Array.from({ length: 12 }, (_, index) => {
              const date = new Date();
              date.setDate(date.getDate() - (index + 1));
              date.setHours(11, 0, 0, 0);
              return {
                slot: date.getTime() / 1000,
                model: "claude-sonnet-4-6",
                project: "/home/office/api",
                input: 220000 + index * 9000,
                output: 40000,
                cacheRead: 30000,
                cacheWrite5m: 2000,
                cacheWrite1h: 0,
              };
            }),
          },
        ],
        coverage: { filesScanned: 4, truncated: false },
      };
  }
  if (
    params.get("visualCaller") === "grok" ||
    (holdUsageVisualReads && (command === "provider_usage_report" || turnsRead))
  )
    return new Promise(() => {});
  if (command === "fetch_claude_usage") {
    quotaFetches.push((args as { accountId: string }).accountId);
    return {
      status: "unavailable",
      error: "Claude usage will update when this account is used again.",
    };
  }
  if (turnsRead) {
    const date = new Date();
    date.setDate(date.getDate() - 1);
    date.setHours(14, 0, 0, 0);
    return {
      truncated: false,
      turns: [
        {
          sessionId: "fixture-session",
          title: "Fixture session",
          project: cwd,
          provider: "codex",
          accountId: "default",
          model: "gpt-5.5",
          startedAt: date.getTime(),
          durationMs: 3_600_000,
          inputTokens: 1000,
          outputTokens: 200,
          cacheReadTokens: 100,
          cacheWriteTokens: 0,
        },
      ],
    };
  }
  if (command === "provider_account_identity")
    return {
      email: stress
        ? "engineering.platform.with.a.long.account.name@example.com"
        : "fixture@example.com",
      plan: "Pro",
    };
  if (command === "provider_model_prices")
    return {
      models: [{ id: "fixture", input: 0.000001, output: 0.000002, cacheRead: 0.0000001 }],
      fetchedAt: Date.now() / 1000,
    };
  if (command === "provider_usage_report" && params.get("analytics") === "1") {
    const { provider, accountId } = args as { provider: string; accountId: string };
    return {
      found: true,
      filesScanned: 10,
      rows:
        accountId === "work"
          ? []
          : Array.from({ length: 21 }, (_, index) => {
              const date = new Date();
              date.setDate(date.getDate() - (Math.floor(index / 3) + 1));
              date.setHours([8, 14, 18][index % 3], 0, 0, 0);
              return {
                slot: date.getTime() / 1000,
                model: provider === "codex" ? "gpt-5.5" : "claude-sonnet-4-6",
                project: index % 3 === 0 ? "C:/fixture/portal" : cwd,
                input: 100000 + index * 3000,
                output: 20000 + index * 1000,
                cacheRead: 10000,
                cacheWrite5m: provider === "claude" ? 1000 : 0,
                cacheWrite1h: 0,
              };
            }),
    };
  }
  if (command === "provider_usage_report")
    return {
      rows: [
        {
          slot: Math.floor(Date.now() / 1000) - 60,
          model: "fixture",
          project: cwd,
          input: 1000 * usageMultiplier,
          output: 200 * usageMultiplier,
          cacheRead: 50,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
      ],
      found: true,
      filesScanned: 1,
    };
  if (command === "session_get") throw new Error("Fixture session is already loaded");
  throw new Error(`Unsupported fixture command: ${command}`);
});
Object.assign(window, {
  usageQuotaFetches: quotaFetches,
  holdUsageVisualReads: () => {
    holdUsageVisualReads = true;
  },
  recolorUsageFixture: (color: "blue" | "pink") =>
    setProviderAccountColor("codex", "default", color),
});
applyThemePreference(params.get("theme") === "light" ? "light" : "dark");
await setLanguagePreference(params.get("lang") === "tr" ? "tr" : "en");
if (params.get("motion") === "off") saveDecorativeMotionEnabled(false);
function OverviewFixture() {
  const [refresh, setRefresh] = useState(0);
  Object.assign(window, {
    refreshUsageFixture: () => {
      usageMultiplier++;
      setRefresh((value) => value + 1);
    },
  });
  return <UsageOverview refresh={refresh} />;
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <main
      className={
        params.get("page") === "1" ? "bycoda-settings-workbench w-full" : "mx-auto max-w-4xl p-4"
      }
    >
      <div data-settings-scroller={params.get("page") === "1" ? "" : undefined}>
        <div
          data-settings-section={params.get("page") === "1" ? "usage" : undefined}
          className={
            params.get("page") === "1" ? "bycoda-settings-form @container/settings" : undefined
          }
        >
          {params.has("visualCaller") ? (
            <VisualCaller view={params.get("visualCaller")!} />
          ) : params.get("footer") === "1" ? (
            <UsageFooter providers={["grok"]} />
          ) : params.get("page") === "1" ? (
            <UsagePage limitsOnly={params.get("limits") === "1"} />
          ) : params.get("overview") === "1" ? (
            <OverviewFixture />
          ) : (
            <UsageBudgets />
          )}
        </div>
      </div>
    </main>
  </QueryClientProvider>,
);
