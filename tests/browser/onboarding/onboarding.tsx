import { FeatureHighlightMarkers } from "../../../src/features/onboarding/ui/FeatureHighlightMarkers";
import GuideHub from "../../../src/features/onboarding/ui/GuideHub";
import GuidedTour from "../../../src/features/onboarding/ui/GuidedTour";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import OnboardingDialog from "../../../src/features/onboarding/ui/OnboardingDialog";
import { OnboardingHost } from "../../../src/features/onboarding/ui/OnboardingHost";
import UsageGuideDialog from "../../../src/features/onboarding/ui/UsageGuideDialog";
import { WorkspaceFeatureGate } from "../../../src/features/settings/ui/WorkspaceFeatureGate";
import { workspaceFeatureChoices } from "../../../src/features/settings/ui/WorkspaceFeatureSettings";
import {
  applyThemePreference,
  loadThemePreference,
} from "../../../src/features/settings/model/appearance";
import { setLanguagePreference } from "../../../src/shared/i18n";
import { Button } from "../../../src/shared/ui/Button";
import { Sheet } from "../../../src/shared/ui/Sheet";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import {
  configureHostCommand,
  configureHostRequest,
} from "../../../src/platform/tauri/hostCommand";
import { localHostRequest } from "../../../src/features/connections/public/localHost";
import { agentDefaultsFixtureCommand } from "../settings/agent-defaults-fixture";
import "../../../src/styles/index.css";

// Isolated browser storage and memory-only IPC. Never connects to the owner's host.
Object.assign(globalThis, { isTauri: true });
mockWindows("main");
// As in main.tsx: the window runs no provider, so every probe is a request to this computer's Host.
configureHostCommand((command, args) =>
  localHostRequest("harness.command", { command, args: args ?? {} }, true),
);
configureHostRequest((method, params) => localHostRequest(method, params ?? {}, true));

const binaryPaths: Record<string, string> = {};

/** The Host's provider commands. `?providers` says which CLIs this computer has. */
function answerProviderCommand(command: string, args: Record<string, unknown>): unknown {
  const provider = String(args.provider);
  const installed = new URLSearchParams(location.search).get("providers");
  const found =
    installed === "all" ||
    (installed !== null && installed !== "none" && (provider === "claude" || provider === "codex"));
  switch (command) {
    case "binary.resolve":
    case "binary.inspect": {
      const path = typeof args.binaryPath === "string" ? args.binaryPath : undefined;
      if (path?.includes("invalid")) throw new Error("Selected file is not a provider CLI");
      if (!path && !found)
        throw new Error(
          `${provider} is not installed on this host or is missing from its PATH. Install its native CLI or standard npm package.`,
        );
      return {
        path: path ?? `C:/fixture/${provider}.exe`,
        ...(command === "binary.inspect" ? { version: `${provider}-cli 1.0.0` } : {}),
      };
    }
    case "binary.paths.read":
      return { saved: { ...binaryPaths }, active: {} };
    case "binary.paths.save":
      if (typeof args.path === "string") binaryPaths[provider] = args.path;
      else delete binaryPaths[provider];
      return { saved: { ...binaryPaths }, active: {} };
    case "auth.status":
      if (provider === "claude") return "signedIn";
      return provider === "codex" ? "signedOut" : "unknown";
    default:
      throw new Error(`Unexpected fixture Host command: ${command}`);
  }
}
mockIPC(
  (command, args) => {
    if (command === "plugin:window|is_visible") return true;
    if (command === "configure_file_access") return "selected-folders";
    if (command === "account_status" && new URLSearchParams(location.search).has("account")) {
      return { configured: true, signedIn: false, apiBaseUrl: null, environment: null };
    }
    const agentDefaults = agentDefaultsFixtureCommand(command, args);
    if (agentDefaults !== undefined) return agentDefaults;
    if (command === "remote_request") {
      const request = args as { method?: string; params?: Record<string, unknown> } | undefined;
      const params = request?.params ?? {};
      if (request?.method === "harness.command")
        return answerProviderCommand(
          String(params.command),
          (params.args ?? {}) as Record<string, unknown>,
        );
      if (request?.method === "generic_acp_list")
        return new URLSearchParams(location.search).get("providers") === "all"
          ? [{ id: "fixture-agent" }]
          : [];
      if (request?.method === "sessions.importKeys") return [];
      throw new Error(`Unexpected fixture Host request: ${request?.method}`);
    }
    if (command === "provider_terminal_profiles") {
      return [
        {
          id: "terminal-work",
          provider: args?.provider,
          label: "Work",
          path: `D:/profiles/${args?.provider}`,
        },
      ];
    }
    if (command === "provider_terminal_profile_connect") {
      return { id: "terminal-work", provider: args?.provider, label: "Work", path: args?.path };
    }
    if (new URLSearchParams(location.search).has("providers")) {
      if (command === "plugin:dialog|open") {
        const options = args?.options as { title?: string } | undefined;
        return options?.title?.includes("Cursor")
          ? "D:/custom/cursor-agent.exe"
          : "D:/custom/codex.exe";
      }
    }
    // The Machines step exists only while a remote machine does; `?noMachines` shows it absent.
    if (command === "remote_machines")
      return new URLSearchParams(location.search).has("noMachines")
        ? []
        : [
            {
              id: "fixture-remote",
              name: "Build box",
              endpoint: "http://192.168.1.20:4000",
              environmentId: "fixture-env",
            },
          ];
    if (command === "import_discover") {
      const base = {
        provider: "claude",
        path: "C:/fixture/a.jsonl",
        providerSessionId: "a",
        cwd: "C:/fixture/alpha",
        cwdExists: true,
        resumable: true,
        firstPrompt: "Fixture",
        startedAt: 1700000000000,
        lastAt: 1700000000000,
        sizeBytes: 100,
        kind: "interactive",
        model: null,
        archived: false,
      };
      return {
        candidates: new URLSearchParams(location.search).has("projects")
          ? [
              base,
              {
                ...base,
                path: "C:/fixture/b.jsonl",
                providerSessionId: "b",
                cwd: "C:/fixture/beta",
              },
            ]
          : [],
        filesScanned: 2,
        filesSkipped: 0,
        elapsedMs: 5,
      };
    }
    if (command.startsWith("resolve_")) throw new Error("Not installed in the browser fixture");
    if (command.startsWith("plugin:")) return null;
    throw new Error(`Unexpected fixture command: ${command}`);
  },
  { shouldMockEvents: true },
);
registerBuiltinHarnesses();
// The optional account and statistics steps lead a real first run; these fixtures cover the
// workspace steps, so both are recorded as already answered.
try {
  if (!new URLSearchParams(location.search).has("account")) {
    localStorage.setItem("bycoda.onboarding.account.v1", "seen");
  }
  // `?account&statistics` leaves the question unanswered so the statistics step shows.
  if (!new URLSearchParams(location.search).has("statistics")) {
    localStorage.setItem(
      "bycoda.account.anonymousStats.consent.v2",
      JSON.stringify({ choice: "off", decidedAt: "2026-01-01T00:00:00.000Z" }),
    );
    localStorage.setItem(
      "bycoda.diagnostics.consent.v1",
      JSON.stringify({ mode: "ask", decidedAt: "2026-01-01T00:00:00.000Z" }),
    );
  }
} catch {
  // Without storage the leading steps stay and the specs fail loudly.
}
applyThemePreference(
  new URLSearchParams(location.search).get("theme") === "light" ? "light" : loadThemePreference(),
);

if (new URLSearchParams(location.search).has("highlight")) {
  localStorage.setItem("bycoda.highlights.v1", JSON.stringify({ baseline: "0.0.0", seen: [] }));
}
function Fixture() {
  const offerModal = new URLSearchParams(location.search).has("offerModal");
  const [open, setOpen] = useState(!offerModal);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has("agents") && !params.has("projects")) return;
    const frame = requestAnimationFrame(() => {
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) =>
          (params.has("projects") ? /^5\s*(Projects|Projeler)/ : /^3\s*(Agents|Ajanlar)/).test(
            button.textContent ?? "",
          ),
        )
        ?.click();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  if (offerModal) {
    return (
      <main>
        <Button onClick={() => setOpen(true)}>Open test account</Button>
        <OnboardingHost
          context={{ projects: 1, sessions: 0, restored: false, transferred: false }}
          onImported={() => {}}
          onOpenProject={() => {}}
          projectCwd="/fixture"
        />
        {open ? <Sheet title="Test account" onClose={() => setOpen(false)} /> : null}
      </main>
    );
  }
  if (new URLSearchParams(location.search).has("highlight")) {
    return (
      <main style={{ padding: 48 }}>
        <button data-usage-guide="project-navigation">Fixture project</button>
        <FeatureHighlightMarkers />
      </main>
    );
  }
  if (new URLSearchParams(location.search).has("guideHub")) {
    return (
      <main>
        <GuideHub
          projectCwd="/fixture"
          onClose={() => {}}
          onStartTour={() => {}}
          onShowStep={() => {}}
        />
      </main>
    );
  }
  if (new URLSearchParams(location.search).has("compactTour")) {
    return (
      <main>
        <button data-usage-guide="project-navigation">Fixture project</button>
        <GuidedTour
          steps={[
            {
              id: "fixture",
              title: "Fixture tour",
              body: "Fixture description",
              targets: ["project-navigation"],
            },
          ]}
          projectCwd="/fixture"
          onEnd={() => {}}
        />
      </main>
    );
  }
  if (new URLSearchParams(location.search).has("guide")) {
    return (
      <main className="min-h-screen bg-background-base p-5 text-content">
        <button onClick={() => setOpen(true)}>Reopen guide</button>
        <div data-usage-guide="project-navigation">Projects</div>
        <div data-usage-guide="changes">Changes</div>
        <div
          data-usage-guide="composer"
          style={{
            position: "fixed",
            insetBlockEnd: 24,
            insetInlineStart: "10%",
            inlineSize: "80%",
          }}
        >
          <textarea aria-label="Fixture composer" />
        </div>
        {open && <UsageGuideDialog onClose={() => setOpen(false)} />}
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-background-base p-5 text-content">
      <button onClick={() => setOpen(true)}>Reopen setup</button>
      <nav aria-label="Fixture tools" className="flex gap-4">
        {workspaceFeatureChoices().map(({ id, label }) => (
          <WorkspaceFeatureGate key={id} id={id}>
            <button>{label}</button>
          </WorkspaceFeatureGate>
        ))}
      </nav>
      {open ? (
        <OnboardingDialog
          onFinish={() => setOpen(false)}
          onImported={() => undefined}
          onOpenProject={() => undefined}
          onStartGuide={() => setOpen(false)}
        />
      ) : (
        <p>Workspace ready</p>
      )}
    </main>
  );
}
void setLanguagePreference(
  new URLSearchParams(location.search).get("lang") === "tr" ? "tr" : "en",
).then(() => createRoot(document.getElementById("root")!).render(<Fixture />));
