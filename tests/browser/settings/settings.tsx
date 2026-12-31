import { writeGeneratorValue } from "../../../src/features/settings/ui/appearance/controls/themeGeneratorSession";
import { presentThemes } from "../../../src/features/settings/runtime/themeTurns";
import { ChatBackgroundMedia } from "../../../src/features/settings/ui/ChatBackgroundMedia";
import { ProjectBackgroundDialog } from "../../../src/features/projects/ui/ProjectBackgroundDialog";
import {
  loadChatBackgroundPath,
  applyChatBackground,
} from "../../../src/features/settings/model/appearance";
import { ImageDropZone } from "../../../src/features/settings/ui/appearance/controls/ImageDropZone";
import { AntigravityAccountSettings } from "../../../src/features/settings/ui/AntigravityAccountSettings";
import { seedProvidersFixture, providersFixtureCommand } from "./settings-providers-fixture";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import { parseCodexModelList } from "../../../src/integrations/harness/providers/codex/codexCatalog";
import {
  markHarnessAvailabilityProbed,
  markHarnessAvailabilitySettled,
  setHarnessVerdict,
} from "../../../src/integrations/harness/core/availabilityState";
import { setHarnessModels } from "../../../src/features/sessions/model/models";
import { agentDefaultsFixtureCommand } from "./agent-defaults-fixture";
import {
  installSignedInAccountFixture,
  signedInAccountCommand,
  signedOutAccountCommand,
} from "./settings-account-fixture";
import { useState } from "react";
import { rememberRemoteProject } from "../../../src/features/connections/public/remoteProjects";
import { VoiceAssistantFixture } from "./voice-assistant-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { initAppearancePreferences } from "../../../src/features/settings/model/appearancePreferences";
import { initWorkspaceBackground } from "../../../src/features/settings/model/workspaceBackground";
import { installInputModality } from "../../../src/shared/ui/inputModality";
import { createRoot } from "react-dom/client";
import { AppearanceStudioHost } from "../../../src/features/settings/public/DesignStudio";
import { ModelOrderLimits } from "../../../src/features/model-routing/ui/order/ModelOrderLimits";
import { workSettingsFixture } from "./settings-work-fixture";
import { orderDraft } from "../../../src/features/model-routing/model/modelRoutingDraft";
import { EMPTY_MODEL_ROUTING } from "../../../src/shared/model/host-contracts/model-routing";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { activityFixture } from "./settings-activity-fixture";
import {
  groupingFixtureSkills,
  installSkillGroupingFixture,
} from "./settings-skill-grouping-fixture";
import { SettingsView } from "../../../src/features/settings/ui/SettingsView";
import { InboxScopeCollection } from "../../../src/features/settings/ui/InboxScopeCollection";
import { WorktreeRow } from "../../../src/features/source-control/ui/WorktreeRow";
import { WorkspaceManagedRow } from "../../../src/features/workspaces/ui/WorkspaceManagedRow";
import { MessagingAccountsCard } from "../../../src/features/settings/ui/integrations/MessagingAccountsCard";
import { FeedbackDialog } from "../../../src/features/account";
import { WorkspaceSettingsSurface } from "../../../src/app/workspace/layout/WorkspaceSettingsSurface";
import {
  SETTINGS_SECTIONS,
  isSettingsSectionId,
  type SettingsSectionId,
} from "../../../src/features/settings/model/settings";
import {
  applyThemePreference,
  saveThemePreference,
} from "../../../src/features/settings/model/appearance";
import {
  isLocale,
  setLanguagePreference,
  setDomainLanguagePreference,
  t,
} from "../../../src/shared/i18n";
import { t as gitText } from "../../../src/shared/i18n/git";
import "../../../src/styles/index.css";

// Memory-only desktop transport. Unknown commands fail closed; no owner host,
// accounts, filesystem, credential store or native deletion can be reached.
// The Host-owned agent defaults sync only runs inside the desktop shell.
Object.assign(globalThis, { isTauri: true });
mockWindows("main");
// Synthetic canonical authority for this UI fixture only. No Native durability or
// cross-process retirement is claimed. Keep CAS, receipts and page identity real.
type FixtureEntry = { key: string; version: number; value: unknown };
const canonicalPage = crypto.randomUUID();
const canonicalScopes = new Map<string, { revision: number; entries: Map<string, FixtureEntry> }>();
const canonicalReceipts = new Map<string, { request: string; result: unknown }>();
if (new URLSearchParams(location.search).get("connections") === "1") {
  canonicalScopes.set("remote-outbox.v2", {
    revision: 1,
    entries: new Map([
      ["migration:complete", { key: "migration:complete", version: 1, value: true }],
    ]),
  });
}
function canonicalFixture(command: string, args: Record<string, unknown>): unknown {
  if (command === "canonical_store_page_token") return canonicalPage;
  if (command === "canonical_store_session_guard_ready") return true;
  const scope = String(args.scope);
  const store = canonicalScopes.get(scope) ?? {
    revision: 0,
    entries: new Map<string, FixtureEntry>(),
  };
  canonicalScopes.set(scope, store);
  const entry = (key: string) => store.entries.get(key) ?? null;
  if (command === "canonical_store_get") return structuredClone(entry(String(args.key)));
  if (command === "canonical_store_read")
    return structuredClone({
      revision: store.revision,
      entries: (args.keys as string[]).flatMap((key) => (entry(key) ? [entry(key)] : [])),
    });
  if (scope === "remote-outbox.v2" && command === "canonical_store_list_bounded") {
    return { revision: store.revision, entries: [], hasMore: false };
  }
  if (command === "canonical_store_list") {
    if (args.expectedRevision != null && args.expectedRevision !== store.revision)
      throw new Error("Fixture canonical snapshot changed");
    return structuredClone({
      revision: store.revision,
      entries: [...store.entries.values()]
        .filter((value) => args.after == null || value.key > String(args.after))
        .sort((a, b) => a.key.localeCompare(b.key))
        .slice(0, Number(args.limit ?? 128)),
    });
  }
  const receiptKey = JSON.stringify([scope, args.operationId]);
  if (command === "canonical_store_receipt")
    return structuredClone(canonicalReceipts.get(receiptKey)?.result ?? null);
  if (command === "canonical_store_transaction") {
    if (args.pageToken !== canonicalPage) throw new Error("Fixture canonical page changed");
    if (args.claim != null) throw new Error("Claimed effects unavailable in Settings fixture");
    const request = JSON.stringify(args);
    const previous = canonicalReceipts.get(receiptKey);
    if (previous) {
      if (previous.request !== request) throw new Error("Fixture canonical operation reused");
      return structuredClone(previous.result);
    }
    const checks = (args.checks ?? []) as Array<{ key: string; version: number | null }>;
    const writes = (args.writes ?? []) as Array<{ key: string; value: unknown }>;
    const applied =
      (args.expectedRevision == null || args.expectedRevision === store.revision) &&
      checks.every((check) => (entry(check.key)?.version ?? null) === check.version);
    if (applied && writes.length) {
      store.revision++;
      for (const write of writes)
        store.entries.set(write.key, {
          key: write.key,
          version: (entry(write.key)?.version ?? 0) + 1,
          value: structuredClone(write.value),
        });
    }
    const result = {
      applied,
      revision: store.revision,
      compacted: false,
      entries: writes.flatMap((write) => (entry(write.key) ? [entry(write.key)] : [])),
    };
    canonicalReceipts.set(receiptKey, { request, result: structuredClone(result) });
    return structuredClone(result);
  }
  throw new Error(`Unsupported canonical Settings fixture command: ${command}`);
}
const skillDocuments = new Map(
  Array.from({ length: 35 }, (_, index) => [
    `/fixture/settings-project/.agents/skills/${index === 0 ? "arc" : `skill-${index}`}/SKILL.md`,
    `---\nname: ${index === 0 ? "arc" : `skill-${index}`}\ndescription: Build and review interfaces using the shared component library.\n---\n\n# Instructions\n\nUse the existing components and preserve project conventions.\n\n${"## Workflow\n\n1. Inspect the page.\n2. Make the change.\n3. Verify the result.\n\n".repeat(12)}`,
  ]),
);
let fixtureAutomaticHostAccess = false;
/** When a fixture computer that later goes quiet first answered. */
const firstAnswerAt: Record<string, number> = {};
const mcpConnections = Array.from({ length: 25 }, (_, index) => ({
  name: index === 0 ? "arc" : `server-${String(index).padStart(2, "0")}`,
  provider: index % 2 === 0 ? "claude" : "codex",
  scope: "user",
  transport: "http",
  configPath: `/fixture/${"long-project-directory/".repeat(8)}config-${index}.json`,
  enabled: index !== 1,
}));
const remoteMcpFixture = new URLSearchParams(location.search).has("mcpRemote");
const managedMcpFixture = new URLSearchParams(location.search).has("managedMcp");
const managedMcpServers = new Map<
  string,
  { name: string; revision: string; enabled: boolean; config: { url: string } }
>();
const remoteMcpMachine = {
  id: "mcp-host",
  environmentId: "mcp-office",
  name: "Office PC",
  endpoint: "http://mcp-fixture.example",
};
const localMcpMachine = {
  id: "mcp-local",
  environmentId: "mcp-desktop",
  name: "This computer",
  endpoint: "http://127.0.0.1:18076",
  localHost: true,
};
const localMcpProject = {
  id: "mcp-local-project",
  name: "Local project",
  cwd: "/fixture/settings-project",
};
type McpCall = { projectId?: string; command: string; args: Record<string, unknown> };
/** This computer's Host owns the provider configuration files; the global scope names no project. */
function localMcpCall({ projectId, command, args }: McpCall): unknown {
  if (projectId !== undefined && projectId !== localMcpProject.id)
    throw new Error("Unknown fixture project");
  if (command === "mcp_discover") return structuredClone(mcpConnections);
  if (command === "claude_mcp_list") return { output: "", timedOut: false };
  if (command === "codex_mcp_list") return [];
  if (command === "mcp_server_config_read")
    return { config: '{"url":"https://mcp.example.com"}', revision: "v1" };
  if (command === "mcp_set_enabled") {
    const server = mcpConnections.find(
      (entry) =>
        entry.provider === args.provider &&
        entry.scope === args.scope &&
        entry.name === args.name &&
        entry.configPath === args.configPath,
    );
    if (!server || server.enabled !== args.expectedEnabled)
      throw new Error("Fixture MCP configuration changed");
    if (new URLSearchParams(location.search).get("mcpToggleError") === "1")
      throw new Error("Fixture MCP write rejected");
    server.enabled = Boolean(args.enabled);
    sessionStorage.setItem("fixture-mcp-toggle", JSON.stringify(args));
    return null;
  }
  throw new Error(`Unsupported fixture MCP command: ${command}`);
}
const remoteMcpProject = remoteMcpFixture
  ? rememberRemoteProject(remoteMcpMachine.environmentId, {
      id: "mcp-site",
      name: "storefront",
      cwd: "/fixture/storefront",
    })
  : undefined;
const remoteMcpConnection = {
  name: "hostinger",
  provider: "codex",
  scope: "user",
  transport: "http",
  configPath: "/fixture/.codex/config.toml",
  enabled: true,
};
let remoteMcpCredential = false;
// Memory-only native consent mirror. No native owner grant or device authority.
const consentFixture = new Map<
  string,
  {
    revision: number;
    active: boolean;
    environmentId: string;
    permissionLevel: string;
    projectIds: string[];
    criticalExclusions: string[];
  }
>();
const imageReviewFixture = new URLSearchParams(location.search).has("appearanceImageReview");
/**
 * `appearanceJob=running|done|failed|interrupted|damaged|unsaved` starts with one job that outlived a
 * reload. With `silent` there is no job, and the Host answers no job request.
 */
const seededJob = new URLSearchParams(location.search).get("appearanceJob");
const generationFixture =
  imageReviewFixture ||
  !!seededJob ||
  new URLSearchParams(location.search).has("appearanceGeneration");
let generatedImageNumber = 0;
type FixtureJob = {
  jobId: string;
  kind: string;
  name: string;
  prompt: string;
  imageProvider?: string;
  revision?: boolean;
  status: string;
  interrupted?: boolean;
  damaged?: boolean;
  startedAt: number;
  error?: string;
};
const appearanceJobs = new Map<string, FixtureJob>();
const appearanceDrawings = new Map<string, string>();
const appearanceReviews = new Map<string, NonNullable<FixtureJobRequest["review"]>>();
type FixtureJobRequest = {
  jobId: string;
  kind: string;
  name: string;
  prompt: string;
  imageProvider?: string;
  currentLook?: string;
  review?: { candidate: Record<string, unknown>; preview?: string; feedback?: string };
};
if (seededJob && seededJob !== "silent")
  appearanceJobs.set("11111111-1111-4111-8111-111111111111", {
    jobId: "11111111-1111-4111-8111-111111111111",
    kind: "image",
    name: "Pine forest at dawn",
    prompt: "Pine forest at dawn",
    imageProvider: "codex",
    status:
      seededJob === "interrupted" || seededJob === "damaged" || seededJob === "signed-out"
        ? "failed"
        : seededJob === "unsaved"
          ? "done"
          : seededJob,
    ...(seededJob === "damaged" ? { damaged: true, error: "The image is damaged." } : {}),
    ...(seededJob === "interrupted" ? { interrupted: true, error: "bycoda Host stopped." } : {}),
    ...(seededJob === "unsaved" ? { error: "The disk is full." } : {}),
    ...(seededJob === "signed-out"
      ? { error: "Failed to authenticate: OAuth session expired and could not be refreshed" }
      : {}),
    startedAt: Date.now(),
    ...(seededJob === "failed"
      ? { error: "Codex stopped before it returned an image. Review before retry." }
      : {}),
  });
/** The Host's job store, in memory: a start answers at once and the work finishes later. */
function appearanceJobRequest(method: string, params: FixtureJobRequest) {
  if (seededJob === "silent") throw new Error("Connection lost.");
  const job = appearanceJobs.get(params.jobId);
  switch (method) {
    case "appearance.jobs.start": {
      if (job) return job;
      const { jobId, kind, name, prompt, imageProvider } = params;
      const review = params.review;
      if (review) {
        appearanceReviews.set(jobId, review);
        document.documentElement.dataset.fixtureAppearanceReview = JSON.stringify({
          candidate: review.candidate.name,
          hasPreview: Boolean(review.preview?.startsWith("/9j/")),
          hasCurrentLook: Boolean(params.currentLook && JSON.parse(params.currentLook).preferences),
          feedback: review.feedback,
        });
      }
      const started: FixtureJob = {
        jobId,
        kind,
        name,
        prompt,
        ...(kind === "image" ? { imageProvider: imageProvider ?? "codex" } : {}),
        ...(review ? { revision: true } : {}),
        status: kind === "themes" || kind === "motion" || imageReviewFixture ? "done" : "running",
        startedAt: Date.now(),
      };
      appearanceJobs.set(jobId, started);
      return started;
    }
    case "appearance.jobs.list":
      return { jobs: [...appearanceJobs.values()].reverse() };
    case "appearance.jobs.result": {
      const review = appearanceReviews.get(params.jobId);
      if (review)
        return {
          suggestions: [{ ...review.candidate, name: "Alpine refined", accent: "#7dc9b1" }],
        };
      if (job?.kind === "motion")
        return {
          design: {
            kind: "motion",
            name: "Amber Sweep",
            motion: {
              name: "Amber Sweep",
              hue: 0,
              saturation: 0,
              accent: "#808080",
              interface: { workingStyle: "sweep", workingStrength: 180 },
              // Older models may try to turn off every global switch for a subtle animation.
              motion: {
                decorative: false,
                tabAnimations: false,
                followSystemMotion: false,
                pauseBackgroundsUnfocused: false,
              },
            },
          },
        };
      if (job?.kind === "themes")
        return {
          suggestions: [
            {
              name: "Alpine",
              hue: 210,
              saturation: 24,
              accent: "#528fea",
              imagePrompt: "Mountain silhouettes",
            },
            { name: "Haze", hue: 270, saturation: 18, accent: "#aa80d9" },
          ],
        };
      // Reading a result again returns the same drawing.
      if (!appearanceDrawings.has(params.jobId))
        appearanceDrawings.set(params.jobId, `/fixture/image-${++generatedImageNumber}.png`);
      return {
        design: { kind: "image", name: "Background", path: appearanceDrawings.get(params.jobId) },
      };
    }
    case "appearance.jobs.cancel":
      if (job?.status === "running") appearanceJobs.set(job.jobId, { ...job, status: "cancelled" });
      return { status: appearanceJobs.get(params.jobId)?.status ?? null };
    case "appearance.jobs.dismiss":
      appearanceJobs.delete(params.jobId);
      return { dismissed: true };
    default:
      throw new Error(`Unexpected ${method}`);
  }
}
if (generationFixture) {
  window.addEventListener("fixture-complete-appearance-drawings", () => {
    for (const [id, job] of appearanceJobs)
      if (job.status === "running") appearanceJobs.set(id, { ...job, status: "done" });
  });
}
const signedInAccount = new URLSearchParams(location.search).get("account") === "signedIn";
const accountFixture = new URLSearchParams(location.search).get("account");
const signedOutAccount = accountFixture === "signedOut" || accountFixture === "unavailable";
if (signedInAccount) installSignedInAccountFixture();
const browserProfileFixture = new URLSearchParams(location.search).has("browserProfiles");
let browserProfileState = {
  agentAccess: true,
  claudeChrome: false,
  autoShow: true,
  recordingFps: 4,
  liveFps: 60,
  localSignIn: true,
  defaultProfileId: null as string | null,
  developmentProfileId: null as string | null,
  profiles: [{ id: "work", name: "Work", agents: false }],
};
let fixtureBrowserSignIn: string | undefined;
mockIPC(
  (command, args) => {
    if (new URLSearchParams(location.search).has("backgroundProbe")) {
      const assets = ((window as any).__designAssets ??= {});
      if (command === "save_chat_background_html") {
        const path = `/fixture/asset-${crypto.randomUUID()}.html`;
        assets[path] = args.content;
        return path;
      }
      if (command === "read_chat_background_html" && assets[String(args.path)])
        return assets[String(args.path)];
      if (command === "read_chat_background_html")
        return "<!doctype html><style>html,body{margin:0;height:100%;background:linear-gradient(135deg,#142a36,#2d615c)}.orb{position:absolute;width:45vmin;height:45vmin;left:30%;top:20%;border:1px solid #bce9dd;border-radius:50%;animation:float 10s infinite alternate}@keyframes float{to{transform:translateY(25px)}}</style><div class=orb></div>";
      if (command === "create_html_preview") {
        const scenes = ((window as any).__backgroundScenes ??= {});
        scenes[String(args.token)] = args.content;
        return args.token;
      }
      if (
        command === "close_html_preview" ||
        command === "remove_chat_background" ||
        command === "remove_project_chat_background"
      )
        return;
      if (command === "save_chat_background" || command === "save_project_chat_background")
        return args.sourcePath;
      if (command === "list_background_library")
        return [
          ...Object.values((window as any).__designLibrary ?? {}),
          ...(new URLSearchParams(location.search).has("backgroundNaming")
            ? [
                {
                  id: "a".repeat(24),
                  path: `/library/${"a".repeat(24)}.html`,
                  createdMs: 1,
                  bytes: 400,
                  source: "generated",
                  prompt: "Generated lake",
                },
                {
                  id: "b".repeat(24),
                  path: `/library/${"b".repeat(24)}.webm`,
                  createdMs: 2,
                  bytes: 400,
                  source: "added",
                  prompt: null,
                },
              ].filter((entry) => !(window as any).__designLibrary?.[entry.id])
            : []),
          {
            id: "c".repeat(24),
            path: "/fixture/scene.html",
            createdMs: 1,
            bytes: 400,
            source: "added",
            prompt: null,
          },
        ];
      if (command === "add_background_library_image") {
        const entry = {
          id: "a".repeat(24),
          path: args.sourcePath,
          createdMs: 1,
          bytes: 400,
          source: "added",
          prompt: null,
        };
        ((window as any).__designLibrary ??= {})[entry.id] = entry;
        return entry;
      }
    }
    // Installed font families the Appearance pickers list; the browser's own fonts render them.
    if (command === "system_fonts_list") return ["Cascadia Code", "JetBrains Mono", "Segoe UI"];
    if (new URLSearchParams(location.search).has("deviceSources")) {
      if (command === "local_host_connect") return localMcpMachine;
      if (command === "remote_machines") return [localMcpMachine, remoteMcpMachine];
      if (command === "remote_request") {
        if (args.method === "environment.describe")
          return {
            environmentId:
              args.machineId === remoteMcpMachine.id
                ? remoteMcpMachine.environmentId
                : localMcpMachine.environmentId,
            capabilities: ["device.host", "host.tools.machine-targets"],
          };
        if (args.method === "devices.status") {
          if (args.machineId === remoteMcpMachine.id) {
            document.body.dataset.officeChecks = String(
              Number(document.body.dataset.officeChecks ?? 0) + 1,
            );
          } else if (!document.body.dataset.localChecks) {
            document.body.dataset.localChecks = "1";
            throw "Offline";
          }
          return { platforms: [{ platform: "android", available: true }] };
        }
      }
    }
    if (browserProfileFixture) {
      const machine = {
        id: "fixture-browser-local",
        name: "This computer",
        localHost: true,
        endpoint: "http://127.0.0.1:9999",
        environmentId: "fixture-browser-local",
      };
      if (command === "local_host_connect") return machine;
      if (command === "remote_request" && args.machineId === machine.id) {
        if (args.method === "environment.describe")
          return { environmentId: machine.environmentId, capabilities: ["browser.profiles.v1"] };
        if (args.method === "browser.profiles.list") return browserProfileState;
        if (args.method === "browser.profiles.sources")
          return {
            defaultBrowser: { browser: "brave", name: "Brave" },
            sources: [
              {
                id: "brave-default",
                browser: "brave",
                browserName: "Brave",
                profileName: "Default",
                isDefault: true,
              },
              {
                id: "edge-work",
                browser: "edge",
                browserName: "Microsoft Edge",
                profileName: "Work",
                isDefault: false,
              },
            ],
          };
        if (args.method === "browser.profiles.update") {
          const input = args.params as { action: string; value: unknown };
          if (input.action === "setBrowserDownloads") throw "Could not update downloads";
          if (input.action === "openProfileSettings") {
            const { sourceId } = input.value as { sourceId: string };
            document.body.dataset.settingsSource = sourceId;
            if (sourceId === "edge-work") throw "Unavailable";
            return null;
          }
          if (input.action === "startSignIn") {
            fixtureBrowserSignIn = (input.value as { name: string }).name;
            return { signInId: "fixture-sign-in" };
          }
          if (input.action === "cancelSignIn") {
            fixtureBrowserSignIn = undefined;
            return null;
          }
          if (input.action === "finishSignIn") {
            if (input.value !== "fixture-sign-in" || !fixtureBrowserSignIn)
              throw "Browser sign-in is no longer open.";
            browserProfileState = {
              ...browserProfileState,
              profiles: [
                ...browserProfileState.profiles,
                {
                  id: "fixture-new-profile",
                  name: fixtureBrowserSignIn,
                  agents: false,
                },
              ],
            };
            fixtureBrowserSignIn = undefined;
          }
          if (input.action === "importBrowser")
            // Tauri command rejections arrive as strings.
            throw "Brave protects this profile's cookies with app-bound encryption, which cannot be imported automatically.";
          if (input.action === "liveFps")
            browserProfileState = { ...browserProfileState, liveFps: Number(input.value) };
          if (input.action === "grant") {
            const grant = input.value as { id: string; agents: boolean };
            browserProfileState = {
              ...browserProfileState,
              profiles: browserProfileState.profiles.map((profile) =>
                profile.id === grant.id ? { ...profile, agents: grant.agents } : profile,
              ),
            };
          }
          if (input.action === "default" || input.action === "development") {
            const field = input.action === "default" ? "defaultProfileId" : "developmentProfileId";
            browserProfileState = { ...browserProfileState, [field]: input.value as string | null };
          }
          return browserProfileState;
        }
      }
    }
    if (new URLSearchParams(location.search).get("mcp") === "1") {
      if (command === "local_host_connect") return localMcpMachine;
      if (command === "remote_request" && args.machineId === localMcpMachine.id) {
        if (args.method === "projects.open") {
          const { cwd } = args.params as { cwd: string };
          if (cwd !== localMcpProject.cwd) throw new Error("Unknown fixture project");
          return localMcpProject;
        }
        if (args.method === "mcp.config.call") return localMcpCall(args.params as McpCall);
      }
    }
    if (remoteMcpFixture) {
      if (command === "remote_machines") return [localMcpMachine, remoteMcpMachine];
      if (command === "remote_request" && args.machineId === localMcpMachine.id) {
        if (args.method === "mcp.remote.status") return { enabled: false, urls: [] };
        if (args.method === "projects.list") return [localMcpProject];
        if (args.method === "mcp.tokens.list" || args.method === "mcp.oauth.status")
          return { tokens: [], servers: [] };
        if (args.method === "mcp.hub.loading.get")
          return {
            policy: { version: 1, mode: "onDemand", direct: [] },
            corrupt: false,
            servers: [],
          };
      }
      if (command === "remote_request" && args.machineId === remoteMcpMachine.id) {
        const input = args.params as {
          command?: string;
          projectId?: string;
          cwd?: string;
          action?: string;
          name?: string;
          revision?: string;
          config?: { url: string };
          enabled?: boolean;
        };
        if (args.method === "mcp.config.call") {
          if (input.command === "mcp_discover")
            return managedMcpFixture
              ? { connections: [], warnings: [], nativeConfigAvailable: false }
              : { connections: [remoteMcpConnection], warnings: [] };
          if (input.command === "codex_mcp_list") return [];
          if (input.command === "mcp_server_config_read")
            return { config: '{"url":"https://mcp.example.com"}', revision: "v1" };
        }
        if (args.method === "mcp.hub.loading.get")
          return {
            policy: { version: 1, mode: "onDemand", direct: [] },
            corrupt: false,
            servers: [],
            managedServers: managedMcpFixture,
            inventory: managedMcpFixture
              ? (input.projectId ? [...managedMcpServers.values()] : []).map(
                  ({ config: _config, ...entry }) => ({
                    name: `bycoda-${entry.name}`,
                    kind: "http",
                    sources: ["bycoda-project"],
                    aliases: [],
                    managed: { ...entry, scope: "project" },
                  }),
                )
              : [
                  {
                    name: "hostinger",
                    kind: "http",
                    sources: ["codex"],
                    aliases: [{ provider: "codex", name: "hostinger" }],
                    projectCredentialsConfigured: !!input.projectId && remoteMcpCredential,
                  },
                ],
          };
        if (args.method === "mcp.hub.servers" && managedMcpFixture) {
          if (!input.name || input.projectId !== remoteMcpProject?.projectId)
            throw new Error("Wrong Hub project");
          const current = managedMcpServers.get(input.name);
          if (input.action === "get" && current) return current;
          if (input.action !== "add" && current?.revision !== input.revision)
            throw new Error("Stale fixture revision");
          const next = {
            name: input.name,
            revision: crypto.randomUUID(),
            enabled: input.enabled ?? current?.enabled ?? true,
            config: input.config ?? current?.config ?? { url: "" },
          };
          managedMcpServers.set(input.name, next);
          return next;
        }
        if (args.method === "mcp.oauth.status") return { servers: [] };
        if (
          args.method === "mcp.projectCredentials.set" &&
          input.projectId === remoteMcpProject?.projectId
        ) {
          remoteMcpCredential = true;
          return { configured: true, kind: "http" };
        }
      }
    }
    if (signedInAccount) {
      const account = signedInAccountCommand(command);
      if (account !== undefined) return account;
    }
    if (signedOutAccount) {
      const account = signedOutAccountCommand(command, accountFixture !== "unavailable");
      if (account !== undefined) return account;
    }
    if (generationFixture && command === "add_background_library_image")
      return {
        id: String(args.sourcePath),
        path: String(args.sourcePath),
        createdMs: generatedImageNumber,
        bytes: 100,
        source: "generated",
        prompt: args.prompt,
      };
    if (generationFixture && command === "save_chat_background") return args.sourcePath;
    if (generationFixture && command === "remote_machines")
      return [
        {
          id: "fixture-appearance-host",
          environmentId: "fixture-appearance-host",
          name: "This computer (local sync)",
          endpoint: "http://127.0.0.1:3777",
          localHost: true,
        },
      ];
    if (
      generationFixture &&
      command === "remote_request" &&
      String(args.method).startsWith("appearance.jobs.")
    )
      return appearanceJobRequest(
        String(args.method),
        args.params as Parameters<typeof appearanceJobRequest>[1],
      );
    if (command === "assistant_consent_get")
      return structuredClone(consentFixture.get(String(args.environmentId)) ?? null);
    if (command === "assistant_consent_set") {
      const environmentId = String(args.environmentId);
      const previous = consentFixture.get(environmentId);
      if (args.expectedRevision !== (previous?.revision ?? 0))
        throw new Error("Native consent revision changed");
      if (
        !["ask", "watch", "projects", "everything"].includes(String(args.permissionLevel)) ||
        !Array.isArray(args.projectIds) ||
        !Array.isArray(args.criticalExclusions)
      )
        throw new Error("Invalid assistant consent");
      const consent = {
        revision: (previous?.revision ?? 0) + 1,
        active: true,
        environmentId,
        permissionLevel: String(args.permissionLevel),
        projectIds: args.projectIds as string[],
        criticalExclusions: args.criticalExclusions as string[],
      };
      consentFixture.set(environmentId, structuredClone(consent));
      return structuredClone(consent);
    }
    const workFixture = workSettingsFixture(command, args);
    if (workFixture) return workFixture.value;
    if (
      command === "list_background_library" &&
      new URLSearchParams(location.search).has("libraryProbe")
    )
      return [
        {
          id: "fixture-image",
          path: "/fixture/image.png",
          createdMs: 1,
          bytes: 10,
          source: "added",
          prompt: null,
        },
      ];
    if (
      command === "messaging_list_accounts" &&
      new URLSearchParams(location.search).has("collectionMessaging")
    )
      return [
        {
          id: "fixture",
          provider: "email",
          label: "Work email",
          identity: "person@example.test",
          config: {},
          connected: true,
        },
        {
          id: "slack-fixture",
          provider: "slack",
          label: "Work Slack",
          identity: "Example workspace",
          config: {},
          connected: true,
        },
      ];
    if (new URLSearchParams(location.search).has("collectionLinear")) {
      if (command === "linear_status") return { connected: true };
      if (command === "linear_list_teams")
        return [
          { id: "eng", name: "Engineering", key: "ENG" },
          { id: "ops", name: "Operations", key: "OPS" },
        ];
    }
    if (new URLSearchParams(location.search).has("collectionJira")) {
      const large = new URLSearchParams(location.search).has("manyProjects");
      if (command === "jira_status")
        return { connected: true, site: "https://example.test", email: "person@example.test" };
      if (command === "jira_list_projects")
        return large
          ? Array.from({ length: 18 }, (_, i) => ({
              id: String(i + 1),
              name: `Engineering team ${i + 1}`,
              key: `ENG${i + 1}`,
            }))
          : [{ id: "1", name: "Engineering", key: "ENG" }];
      if (command === "jira_list_boards")
        return large
          ? Array.from({ length: 10 }, (_, i) => ({
              id: i + 1,
              name: `Delivery ${i + 1}`,
              type: "scrum",
            }))
          : [{ id: 1, name: "Engineering board", type: "scrum" }];
    }
    const providerFixture = providersFixtureCommand(command, args);
    if (providerFixture !== undefined) return providerFixture;
    if (command.startsWith("canonical_store_")) return canonicalFixture(command, args);
    const activity = activityFixture(command, args);
    if (activity !== undefined) return activity;
    if (!new URLSearchParams(location.search).has("voice")) {
      const agentDefaults = agentDefaultsFixtureCommand(command, args);
      if (agentDefaults !== undefined) return agentDefaults;
    }
    // Voice setup is entirely synthetic. It never reaches the owner's host or installs files.
    const voiceFixture = new URLSearchParams(location.search).get("voice");
    if (voiceFixture) {
      const machine = {
        id: "fixture-voice-local",
        name: "This computer",
        localHost: true,
        endpoint: "http://127.0.0.1:9999",
        environmentId: "fixture-voice-local",
      };
      if (command === "local_host_connect") return voiceFixture === "error" ? null : machine;
      if (command === "remote_machines") return [machine];
      if (command === "plugin:dialog|open") return "/fixture/voice/existing-model";
      if (command === "remote_request") {
        const config = (args.params as { config?: Record<string, unknown> })?.config ?? {};
        const installed =
          voiceFixture === "ready" ||
          voiceFixture === "cpu-only" ||
          sessionStorage.getItem("fixture-voice-installed") === "1";
        const installedConfig = {
          natural: config.natural !== false,
          python: "/fixture/voice/bin/python",
          whisperPath: "/fixture/voice/models/whisper",
          ttsPath: "/fixture/voice/models/natural",
        };
        if (args.method === "environment.describe")
          return {
            environmentId: machine.environmentId,
            capabilities: [
              "voice.local.v1",
              "voice.cloud.v1",
              "voice.local.setup.v1",
              "assistant.v1",
              "desktop.control.v1",
            ],
          };
        if (
          ["assistant.request", "desktop.request", "desktop.helper.request"].includes(
            args.method as string,
          )
        ) {
          return import("../assistant/assistant-room-mocks").then(({ hostToolRequest }) =>
            hostToolRequest("", "assistant.v1", args.method as string, args.params),
          );
        }
        if (args.method === "voice.cloud.status")
          return {
            elevenlabs: false,
            openrouter: false,
            xai: voiceFixture === "ready",
            openai: voiceFixture === "ready",
          };
        if (args.method === "voice.local.inspect" && voiceFixture === "stalled")
          return new Promise(() => {});
        if (args.method === "voice.local.inspect")
          return installed
            ? {
                ready: true,
                missing: [],
                ...installedConfig,
                ...(voiceFixture === "cpu-only"
                  ? { gpu: "NVIDIA GeForce RTX 4070", accelerated: false }
                  : {}),
              }
            : {
                ready: false,
                missing: ["faster-whisper", "Whisper model", "voxcpm", "VoxCPM2 model"],
                python: "/fixture/python3",
              };
        // Synthetic local transcription catalog: one selected, one installed, one downloading.
        if (args.method === "voice.local.models")
          return [
            {
              id: "small",
              label: "Whisper Small",
              path: "fixture/small",
              installed: true,
              sizeBytes: 464e6,
              format: "faster-whisper",
            },
            {
              id: "gguf-small",
              label: "Whisper Small",
              path: "fixture/gguf-small",
              installed: true,
              sizeBytes: 257e6,
              format: "gguf",
              languages: ["tr", "en"],
            },
            {
              id: "gguf-nemotron",
              label: "Nemotron Streaming 3.5",
              path: "fixture/nemotron",
              installed: false,
              sizeBytes: 716e6,
              format: "gguf",
              languages: ["tr", "en"],
              recommended: true,
            },
            {
              id: "gguf-medium",
              label: "Whisper Medium",
              path: "fixture/medium",
              installed: false,
              sizeBytes: 793e6,
              format: "gguf",
              languages: ["tr", "en"],
              recommended: true,
            },
            {
              id: "large-v3-turbo",
              label: "Whisper Large v3 Turbo",
              path: "fixture/turbo",
              installed: false,
              sizeBytes: 1.5e9,
              format: "faster-whisper",
            },
          ];
        if (args.method === "voice.local.modelStatus")
          return voiceFixture === "model-downloading"
            ? {
                state: "working",
                action: "download",
                id: "gguf-medium",
                bytesDone: 300e6,
                bytesTotal: 793e6,
              }
            : { state: "idle" };
        if (args.method === "voice.local.setup") {
          sessionStorage.setItem("fixture-voice-install-request", JSON.stringify(config));
          sessionStorage.setItem("fixture-voice-install-polls", "0");
          return { state: "installing", stage: "environment", requestedConfig: config };
        }
        if (args.method === "voice.local.setupStatus") {
          const requested = sessionStorage.getItem("fixture-voice-install-request");
          if (!requested && voiceFixture !== "installing") return { state: "idle" };
          const requestedConfig = requested ? JSON.parse(requested) : { natural: true };
          const polls = Number(sessionStorage.getItem("fixture-voice-install-polls") ?? "0") + 1;
          sessionStorage.setItem("fixture-voice-install-polls", String(polls));
          if (voiceFixture === "installing" || polls < 2)
            return { state: "installing", stage: "models", requestedConfig };
          sessionStorage.setItem("fixture-voice-installed", "1");
          return { state: "ready", config: installedConfig, requestedConfig };
        }
      }
    }
    // Synthetic terminal preferences, isolated from the owner's hosts.
    const shellFixture = new URLSearchParams(location.search).get("terminal");
    if (shellFixture) {
      const profiles = [
        {
          id: "pwsh",
          name: "PowerShell 7",
          path: "C:/Program Files/PowerShell/7/pwsh.exe",
          kind: "powershell",
        },
        { id: "bash", name: "Git Bash", path: "C:/Program Files/Git/bin/bash.exe", kind: "bash" },
        { id: "cmd", name: "Command Prompt", path: "C:/Windows/System32/cmd.exe", kind: "cmd" },
        { id: "wsl", name: "WSL", path: "C:/Windows/System32/wsl.exe", kind: "wsl" },
      ];
      if (command === "terminal_profiles") {
        const scans = Number(sessionStorage.getItem("fixture-shell-scans") ?? 0) + 1;
        sessionStorage.setItem("fixture-shell-scans", String(scans));
        if (shellFixture === "discovery-error" && scans === 1)
          throw new Error("Fixture discovery failed");
        return {
          profiles: shellFixture === "empty" ? [] : profiles,
          defaultId: "pwsh",
          chosenId:
            shellFixture === "missing"
              ? "removed-shell"
              : sessionStorage.getItem("fixture-shell-local"),
        };
      }
      if (command === "set_terminal_profile") {
        sessionStorage.setItem("fixture-shell-local", (args.id as string) ?? "");
        return;
      }
      if (command === "remote_machines")
        return shellFixture === "empty"
          ? []
          : [
              {
                id: "fixture-local",
                name: "This computer (local sync)",
                localHost: true,
                endpoint: "http://127.0.0.1:9999",
                environmentId: "fixture-local",
              },
              {
                id: "fixture-remote",
                name: "Development server with a long descriptive name",
                endpoint: "http://192.0.2.1:9999",
                environmentId: "fixture-remote",
              },
            ];
      if (
        command === "remote_request" &&
        (args.method === "shell.profiles" || args.method === "shell.setProfile")
      ) {
        const key = `fixture-shell-${args.machineId}`;
        if (
          shellFixture === "host-error" &&
          args.machineId === "fixture-remote" &&
          !sessionStorage.getItem("fixture-host-retried")
        ) {
          sessionStorage.setItem("fixture-host-retried", "1");
          throw new Error("Fixture host unavailable");
        }
        if (args.method === "shell.setProfile") {
          if (shellFixture === "save-error") throw new Error("Fixture shell save failed");
          sessionStorage.setItem(key, (args.params as { profile: string | null }).profile ?? "");
        }
        return { profiles, defaultId: "pwsh", chosenId: sessionStorage.getItem(key) };
      }
    }
    // Synthetic saved-secret metadata for Settings > Secrets (`?secrets=1`; `empty` lists none).
    const secretsFixture = new URLSearchParams(location.search).get("secrets");
    if (secretsFixture) {
      if (command === "remote_machines")
        return [
          {
            id: "fixture-local",
            name: "This computer (local sync)",
            localHost: true,
            endpoint: "http://127.0.0.1:9999",
            environmentId: "fixture-local",
          },
        ];
      if (command === "remote_request" && args.method === "projects.list")
        return [
          { id: "fixture-project-a", cwd: "/fixture/project-a", name: "clinic" },
          { id: "fixture-project-b", cwd: "/fixture/project-b", name: "pf-ui-portal" },
        ];
      if (command === "remote_request" && args.method === "secrets.owner.list") {
        const day = 86_400_000;
        const secret = (
          n: number,
          projectId: string,
          name: string,
          expiresAt: number | null,
          purpose = `Synthetic fixture purpose ${n}`,
        ) => ({
          secretRef: `fixture-secret-${n}`,
          projectId,
          name,
          purpose,
          createdAt: Date.now() - n * day,
          expiresAt,
          materialized: false,
        });
        return {
          secrets:
            secretsFixture === "empty"
              ? []
              : [
                  secret(1, "fixture-project-a", "Cloudflare API token (fixture)", null),
                  secret(2, "fixture-project-a", "OpenAI API key (fixture)", null),
                  secret(
                    3,
                    "fixture-project-b",
                    "Staging DB password (fixture)",
                    Date.now() + 2 * day,
                  ),
                  // Long, URL-bearing purposes: the description must wrap inside the label column.
                  secret(
                    4,
                    "fixture-project-a",
                    "DOKPLOY_API_KEY",
                    null,
                    "Clinic production stack'lerini Dokploy'da kurmak için API anahtarı. http://100.106.53.9:3000 > Settings > Profile > API/CLI bölümünden oluşturup buraya yapıştır. Sohbete yazma.",
                  ),
                  secret(
                    5,
                    "fixture-project-b",
                    "PF_PORTAL_LOGIN_PASSWORD",
                    null,
                    "Keycloak (dev-pf-auth) 'Geçersiz kullanıcı adı veya şifre' dedi; localhost:3000 girişi için şifreyi yeniden girin (kullanıcı adı yanlışsa sonra onu da isteyeceğim)",
                  ),
                  secret(
                    6,
                    "fixture-project-a",
                    "UNBROKEN_URL_TOKEN",
                    null,
                    "https://example.invalid/very/long/unbroken/path/segment/that/never/breaks/for/a/whitespace/opportunity/at/all/0123456789abcdef",
                  ),
                ],
        };
      }
    }
    if (new URLSearchParams(location.search).get("connections") === "1") {
      const machines = [
        {
          id: "fixture-local",
          name: "This computer",
          localHost: true,
          environmentId: "fixture-local-env",
          endpoint: "http://127.0.0.1:3776",
        },
        {
          id: "fixture-remote",
          name: "Studio Mac",
          environmentId: "fixture-remote-env",
          endpoint: "ssh://owner@studio.local",
          ssh: {
            target: "owner@studio.local",
            alternate: "owner@studio-tailnet",
            remotePort: 3776,
          },
        },
      ];
      // One machine per status for the machine-row screenshots: `?statuses=1`.
      const statusFixture = new URLSearchParams(location.search).get("statuses") === "1";
      // What the Studio Mac does: `?studio=quiet` answers and then drops, `?studio=home` has no
      // address that works away from home.
      const studio = new URLSearchParams(location.search).get("studio");
      if (statusFixture) {
        const ssh = (target: string) => ({ target, remotePort: 3776 });
        machines.push(
          {
            id: "fixture-garage",
            name: "Garage PC",
            environmentId: "fixture-garage-env",
            endpoint: "ssh://me@garage",
            ssh: ssh("me@garage"),
          },
          {
            id: "fixture-office",
            name: "Office Linux",
            environmentId: "fixture-office-env",
            endpoint: "ssh://me@office",
            ssh: ssh("me@office"),
          },
          {
            id: "fixture-lab",
            name: "Lab Mac",
            environmentId: "fixture-lab-env",
            endpoint: "ssh://me@lab",
            ssh: ssh("me@lab"),
          },
          {
            id: "fixture-pi",
            name: "Pi Zero",
            environmentId: "fixture-pi-env",
            endpoint: "ssh://me@pi",
            ssh: ssh("me@pi"),
          },
          {
            id: "fixture-nas",
            name: "Old NAS",
            environmentId: "fixture-nas-env",
            endpoint: "ssh://me@nas",
            ssh: ssh("me@nas"),
          },
          {
            id: "fixture-cloud",
            name: "Cloud box",
            environmentId: "fixture-cloud-env",
            endpoint: "https://cloud.example.com",
          },
        );
      }
      const routeSet: Record<string, unknown> = {
        "fixture-remote": {
          prefer: "saved",
          tailscaleHere: true,
          active: studio === "home" ? "owner@studio.local" : "owner@studio-tailnet",
          routes: [
            {
              address: "owner@studio.local",
              kind: "lan",
              source: "saved",
              enabled: true,
              resolved: "192.168.1.30",
              onThisNetwork: studio === "home",
            },
            ...(studio === "home"
              ? []
              : [
                  {
                    address: "owner@studio-tailnet",
                    kind: "tailscale",
                    source: "other",
                    enabled: true,
                    resolved: "100.97.82.4",
                  },
                  {
                    address: "100.97.82.4:3778",
                    kind: "tailscale",
                    source: "direct",
                    enabled: true,
                  },
                ]),
          ],
        },
        "fixture-cloud": {
          prefer: "saved",
          active: "calm-river.trycloudflare.com",
          routes: [
            {
              address: "calm-river.trycloudflare.com",
              kind: "tunnel",
              source: "account",
              enabled: true,
            },
          ],
        },
      };
      if (command === "remote_machine_routes") {
        const id = args.machineId as string;
        return (
          routeSet[id] ?? {
            prefer: "saved",
            tailscaleHere: true,
            active: null,
            routes: [
              { address: "192.168.1.40", kind: "lan", source: "saved", enabled: true },
              { address: "100.97.82.9", kind: "tailscale", source: "reported", enabled: true },
            ],
          }
        );
      }
      if (command === "remote_machine_route_check")
        return statusFixture
          ? []
          : [
              { address: "owner@studio.local", reachable: studio === "home" },
              { address: "owner@studio-tailnet", reachable: true },
            ];
      // Machines found on this computer that are not added yet, for the Add list.
      if (command === "discover_machine_candidates")
        return [
          ["HSM-DC-01", ["servers"]],
          ["github.com", ["known-hosts"]],
          ["LM-VM-2", ["servers"]],
          ["dev-mac", ["known-hosts", "ssh-config"]],
          ["petrol ofisi", ["servers"]],
          ["staging.brewline.localtest.me", ["known-hosts"]],
          ["UBUNTU-NTP-01", ["servers"]],
        ].map(([name, sources]) => ({
          key: `ssh:${name}`,
          name,
          sources,
          routes: [{ address: name, kind: "name" }],
          sshUser: "me",
          alreadyAdded: false,
        }));
      if (command === "remote_machines") return machines;
      if (command === "local_host_bundle_status") return { state: "current" };
      if (command === "local_host_mode")
        return { mode: "service", registered: true, mismatch: false, switchSupported: true };
      if (command === "remote_request") {
        const machine = machines.find((entry) => entry.id === args.machineId)!;
        // No Pi endpoint has answered yet. Opening Network also polls device and tunnel status.
        if (statusFixture && machine.id === "fixture-pi")
          throw "RPC_WS_OVERLOAD: Host read capacity is busy; retry later.";
        if (statusFixture && machine.id === "fixture-office") throw "Machine is unreachable";
        // Answers for two seconds and then drops, like a computer that goes to sleep.
        if (
          (statusFixture && machine.id === "fixture-garage") ||
          (studio === "quiet" && machine.id === "fixture-remote")
        ) {
          firstAnswerAt[machine.id] ??= Date.now();
          if (Date.now() - firstAnswerAt[machine.id]! > 2_000) throw "Machine is unreachable";
        }
        if (args.method === "devServers.tunnelAccess") return { enabled: true };
        if (args.method === "desktop.access.status")
          return {
            enabled: true,
            state: "ready",
            caPin: `sha256/${"A".repeat(43)}=`,
            lan: { address: "192.168.1.20", port: 3778, endpoint: "https://192.168.1.20:3778" },
            tailscale: { address: "100.97.82.9", port: 3778, endpoint: "https://100.97.82.9:3778" },
          };
        // Turning on a listener that is on changes nothing.
        if (args.method === "mobile.access.status" || args.method === "mobile.access.enable") {
          const mode = (args.params as { mode?: string })?.mode ?? "lan";
          // `?phone=unavailable`: the LAN listener could not bind; several adapters exist.
          if (mode === "lan" && new URLSearchParams(location.search).get("phone") === "unavailable")
            return {
              mode,
              state: "unavailable",
              addresses: ["192.168.2.108", "192.168.95.2"],
              addressInterfaces: { "192.168.2.108": "Ethernet", "192.168.95.2": "Ethernet 5" },
              reason:
                "The mobile port is blocked by Windows or system policy. Choose another port or check network permissions.",
              networkHint:
                "Windows treats this network as Public, which can block your phone. Set it to Private in Windows network settings.",
            };
          return mode === "lan"
            ? {
                mode,
                state: "ready",
                endpoint: "http://192.168.1.20:3777",
                lanKey: "ab".repeat(32),
                addresses: ["192.168.1.20"],
              }
            : {
                mode,
                // `?phone=home`: Tailscale is not open to phones.
                ...(new URLSearchParams(location.search).get("phone") === "home"
                  ? { state: "setup-required", addresses: ["100.97.82.9"] }
                  : {
                      state: "ready",
                      endpoint: "http://100.97.82.9:3777",
                      lanKey: "cd".repeat(32),
                    }),
              };
        }
        if (args.method === "mobile.pairing.create")
          return {
            pairingId: "fixture-pair",
            ticket: "a".repeat(43),
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
            environmentId: machine.environmentId,
          };
        if (args.method === "devices.paired") {
          const now = Date.now();
          return {
            devicesTruncated: false,
            devices:
              machine.id === "fixture-local"
                ? [
                    {
                      id: "d-self",
                      name: "Desktop",
                      isCurrent: true,
                      kind: "desktop",
                      canManageDevices: true,
                      isLocalDesktop: true,
                    },
                    {
                      id: "d-pixel",
                      name: "Barış'ın Pixel 9 Pro",
                      isCurrent: false,
                      kind: "phone",
                      canManageDevices: true,
                      pairedAt: now - 9 * 86_400_000,
                      lastSeenAt: now - 4 * 60_000,
                    },
                    // `?stale=1`: the key this phone used before it paired again.
                    ...(new URLSearchParams(location.search).get("stale") === "1"
                      ? [
                          {
                            id: "d-pixel-old",
                            name: "Barış'ın Pixel 9 Pro",
                            isCurrent: false,
                            kind: "phone",
                            canManageDevices: true,
                            pairedAt: now - 60 * 86_400_000,
                            lastSeenAt: now - 20 * 86_400_000,
                          },
                        ]
                      : []),
                    {
                      id: "d-iphone",
                      name: "iPhone 16",
                      isCurrent: false,
                      kind: "phone",
                      canManageDevices: false,
                      pairedAt: now - 30 * 86_400_000,
                    },
                  ]
                : [
                    {
                      id: "r-self",
                      name: "Desktop",
                      isCurrent: true,
                      kind: "desktop",
                      canManageDevices: false,
                    },
                    {
                      id: "r-local",
                      name: "Studio Mac desktop",
                      isCurrent: false,
                      kind: "desktop",
                      canManageDevices: true,
                      isLocalDesktop: true,
                    },
                    {
                      id: "r-pixel",
                      name: "Barış'ın Pixel 9 Pro",
                      isCurrent: false,
                      kind: "phone",
                      canManageDevices: false,
                      lastSeenAt: now - 2 * 3_600_000,
                    },
                  ],
          };
        }
        if (args.method === "devices.revokeOther") return { revoked: true };
        if (args.method === "devices.setManagement") return { updated: true };
        if (args.method === "mobile.pairing.status") return { state: "pending" };
        if (args.method === "mobile.pairing.cancel") return {};
        if (args.method === "environment.describe") {
          return {
            environmentId: machine.environmentId,
            providers: ["codex", "claude"],
            capabilities:
              statusFixture && machine.id === "fixture-lab"
                ? ["tunnels.manage"]
                : [
                    "workspace.run",
                    "workspaces.managed.v1",
                    "workspaces.policy.v1",
                    "git.worktreeCreate",
                    "tunnels.manage",
                    "devices.paired",
                    "devices.revokeOther",
                    "devices.setManagement",
                  ],
            ...(statusFixture
              ? { buildIdentity: { buildId: machine.id === "fixture-lab" ? "0.7.8" : "0.7.9" } }
              : {}),
          };
        }
        if (args.method === "tunnels.status")
          return {
            automaticHostAccess: fixtureAutomaticHostAccess,
            environmentId: machine.environmentId,
            hostLocalUrl: "http://127.0.0.1:3776",
            publicReachability: "unverified",
            providers: [
              { provider: "cloudflare", installed: true, credential: "not-required" },
              { provider: "ngrok", installed: true, credential: "missing" },
              { provider: "tailscale", installed: true, credential: "not-required" },
            ],
            tunnels: fixtureAutomaticHostAccess
              ? [
                  {
                    id: "00000000-0000-0000-0000-000000000003",
                    provider: "cloudflare",
                    target: "host",
                    localUrl: "http://127.0.0.1:3776",
                    state: "ready",
                    startedAt: Date.now(),
                    canStop: true,
                    publicUrl: "https://fixture.trycloudflare.com",
                  },
                ]
              : machine.id === "fixture-local" &&
                  new URLSearchParams(location.search).has("sharing-history")
                ? [
                    {
                      id: "00000000-0000-0000-0000-000000000001",
                      provider: "cloudflare",
                      target: "host",
                      localUrl: "http://127.0.0.1:3776",
                      state: "stopped",
                      startedAt: 1,
                      canStop: false,
                    },
                    {
                      id: "00000000-0000-0000-0000-000000000002",
                      provider: "ngrok",
                      target: "dev-server",
                      localUrl: "http://127.0.0.1:3000",
                      state: "ready",
                      startedAt: 2,
                      canStop: true,
                      publicUrl: "https://fixture.ngrok-free.app",
                    },
                  ]
                : [],
          };
        if (args.method === "tunnels.start" && args.params.automatic === true) {
          fixtureAutomaticHostAccess = true;
          return {};
        }
        if (args.method === "tunnels.stop") {
          fixtureAutomaticHostAccess = false;
          return {};
        }
      }
    }
    if (
      new URLSearchParams(location.search).get("mcpError") === "1" &&
      command === "mcp_provider_login"
    ) {
      throw new Error(
        `Fixture login failed for ${String(args.name)}: ${"unreachable-server-".repeat(12)}`,
      );
    }
    if (new URLSearchParams(location.search).get("skills") === "1") {
      // `machines=1` adds one connected machine that shares only some skills.
      if (new URLSearchParams(location.search).get("machines") === "1") {
        if (command === "remote_machines")
          return [
            {
              id: "machine-tailm",
              name: "tailm",
              endpoint: "http://tailm.example",
              environmentId: "env-tailm",
            },
          ];
        if (command === "remote_request") {
          const request = (args.params ?? {}) as { command?: string; args?: { path?: string } };
          if (request.command === "skill_policy_get")
            return { disabledNames: [], disabledPaths: [] };
          if (request.command === "list_skills")
            return ["arc", "skill-1", "skill-3", "remote-notes"].map((name) => ({
              name,
              path: `/home/fixture/.agents/skills/${name}/SKILL.md`,
              scope: "user",
              source: "agents",
              description: "Skill on the connected machine.",
            }));
          if (request.command === "skill_export")
            return {
              name: "remote-notes",
              files: [
                { path: "SKILL.md", data: btoa("---\nname: remote-notes\n---\n\n# Notes\n") },
              ],
            };
        }
      }
      if (command === "skill_policy_get") return { disabledNames: ["skill-2"], disabledPaths: [] };
      if (command === "list_skills" && params.has("skillGrouping"))
        return groupingFixtureSkills.map(([name, description]) => ({
          name,
          path: `/fixture/user/.agents/skills/${name}/SKILL.md`,
          scope: "user",
          source: "agents",
          description,
        }));
      if (command === "list_skills" && params.has("skillGroupSources")) {
        return [
          ["find-skills", "agents", "Discover skills shared across supported tools."],
          ["find-skills", "claude", "Find skills from the Claude Code catalog."],
          ["skill-creator", "codex", "Create or refine a Codex skill."],
          ["skill-creator", "claude", "Create and evaluate a Claude Code skill."],
          // Same name and source as the first row, in another scope.
          ["find-skills", "agents", "Project copy of the shared skill finder.", "project"],
        ].map(([name, source, summary, scope = "user"]) => ({
          name,
          path: `/fixture/${scope}/.${source}/skills/${name}/SKILL.md`,
          scope,
          source,
          description: `${summary} Follow the detailed workflow to preserve existing instructions, supporting assets, and project conventions when using the skill across different workspaces.`,
        }));
      }
      if (command === "list_skills")
        return [...skillDocuments.keys()].map((path, index) => ({
          name: index === 0 ? "arc" : `skill-${index}`,
          path,
          scope: index < 20 ? "user" : "project",
          source: "agents",
          description: "Build and review interfaces using the shared component library.",
        }));
      if (command === "read_text_file") return skillDocuments.get(args.path as string);
      if (command === "write_text_file") {
        skillDocuments.set(args.path as string, args.content as string);
        return;
      }
    }
    if (command.startsWith("plugin:event|")) return null;
    if (command === "quick_composer_set_enabled") return null;
    if (command === "plugin:app|version") return "0.5.70-fixture";
    if (new URLSearchParams(location.search).has("buildDetails")) {
      if (command === "plugin:app|identifier") return "com.bycoda.desktop";
      if (command === "build_identity")
        return {
          schemaVersion: 1,
          buildId: "4b9e2169b0bd3864cebb-local",
          version: "0.5.70-fixture",
          channel: "local",
          mode: "debug",
          repositoryId: "fixture",
          branch: "main",
          head: "266df5262".padEnd(40, "0"),
          sourceFingerprint: "fixture",
          dirtyPaths: [],
          capturedAt: 1,
          components: { web: "fixture", native: "fixture", host: "fixture" },
          includedSources: [],
        };
    }
    if (
      [
        "remote_machines",
        "generic_acp_list",
        "mcp_discover",
        "skills_list",
        "provider_accounts",
        "provider_account_list",
        "provider_binaries",
        "terminal_profiles",
        "list_skills",
        "session_list_by_project",
        "jira_list_projects",
        "jira_list_boards",
        "linear_list_teams",
        "git_branches",
      ].includes(command)
    )
      return [];
    if (command === "git_worktrees")
      return { worktrees: [], branches: [], defaultRoot: "/fixture/worktrees" };
    if (command === "claude_mcp_list") return "";
    if (
      [
        "git_github_status",
        "gitlab_status",
        "azure_devops_status",
        "jira_status",
        "linear_status",
      ].includes(command)
    )
      return { connected: false, installed: false, url: "", organization: "", site: "", email: "" };
    throw new Error(`Unavailable in isolated Settings fixture: ${command}`);
  },
  { shouldMockEvents: true },
);
if (new URLSearchParams(location.search).has("libraryProbe")) {
  (window as any).__TAURI_INTERNALS__.convertFileSrc = () =>
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
}
if (generationFixture) {
  (window as any).__TAURI_INTERNALS__.convertFileSrc = (path: string) => {
    const second = path.includes("image-2");
    const sky = second ? "#3a645f" : "#253856";
    const mountains = second ? "#172c32" : "#101b36";
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><path fill="${sky}" d="M0 0h1280v720H0z"/><circle fill="#e3c59e" cx="965" cy="225" r="82"/><path fill="${mountains}" d="M0 545 282 276l212 218 286-327 500 383v170H0z"/><path fill="#121f28" d="m0 624 331-129 145 87 304-109 500 177v70H0z"/></svg>`)}`;
  };
}

seedProvidersFixture();
if (generationFixture) {
  registerBuiltinHarnesses();
  if (!seededJob) writeGeneratorValue("autoRefine", false, true);
  writeGeneratorValue("choice", { harness: "codex", model: "codex:auto" }, undefined);
  writeGeneratorValue("roleInitialized", true, false);
  presentThemes(
    "fixture-looks",
    [
      { name: "Meadow", hue: 140, saturation: 24, accent: "#69b68e" },
      { name: "Bay", hue: 190, saturation: 32, accent: "#51b9dc" },
    ],
    "",
    true,
  );
}
if (new URLSearchParams(location.search).has("appearanceModelSpeed")) {
  setHarnessVerdict("codex", "present");
  markHarnessAvailabilityProbed();
  markHarnessAvailabilitySettled();
  setHarnessModels(
    "codex",
    parseCodexModelList([
      {
        model: "gpt-6.2-sol",
        supportedReasoningEfforts: ["low", "high"],
        serviceTiers: [{ id: "priority", name: "Fast" }, { id: "ultrafast" }],
      },
      {
        model: "gpt-6.2-astra",
        supportedReasoningEfforts: ["low", "high"],
        serviceTiers: [{ id: "priority", name: "Fast" }],
      },
      { model: "without-speed", supportedReasoningEfforts: ["low", "high"] },
    ]),
  );
  writeGeneratorValue("choice", { harness: "codex", model: "codex:gpt-6.2-sol" }, undefined);
}
if (new URLSearchParams(location.search).has("generatorSuggestions")) {
  presentThemes(
    "fixture-looks",
    [{ name: "Fixture meadow", hue: 140, saturation: 24, accent: "#69b68e" }],
    "",
    true,
  );
}
const params = new URLSearchParams(location.search);
if (params.has("skillGrouping")) installSkillGroupingFixture();
if (params.has("backgroundProbe")) {
  if (params.has("backgroundVideo"))
    localStorage.setItem("bycoda.chatBackgroundPath", "/fixture/video.webm");
  (window as any).__TAURI_INTERNALS__.convertFileSrc = (path: string, protocol: string) =>
    protocol === "html-preview"
      ? `http://background-preview.test/${path}`
      : `http://background-asset.test/${encodeURIComponent(path)}`;
  applyChatBackground(loadChatBackgroundPath());
}
const theme = params.get("theme") === "light" ? "light" : "dark";
saveThemePreference(theme);
applyThemePreference(theme);
initAppearancePreferences();
// The app applies the stored workspace background at startup, before any settings card mounts.
initWorkspaceBackground();
// The app tracks keyboard versus pointer input at startup; keyboard-only focus cues depend on it.
installInputModality();
const language = params.get("lang");
const initial = params.get("section");
function ModelLimitsFixture() {
  const uncertain = params.has("uncertain");
  const reached = params.has("reached");
  const usage = {
    machineId: "fixture",
    machineName: "Workstation",
    maxRunningTasks: 2,
    dailyAgentMinutes: params.has("unlimited") ? 0 : 120,
    usedMinutes: reached ? 125 : 75,
    limitReached: reached,
    usageUncertain: uncertain,
  };
  const [draft, setDraft] = useState(() =>
    orderDraft({ ...EMPTY_MODEL_ROUTING, version: 0, updatedAt: 0 }, usage),
  );
  return (
    <main className="min-h-screen bg-background-base p-6 text-content">
      <div className="mx-auto max-w-xl">
        <ModelOrderLimits draft={draft} usage={usage} onChange={setDraft} />
      </div>
    </main>
  );
}
function Fixture() {
  const [section, setSection] = useState<SettingsSectionId>(
    isSettingsSectionId(initial) ? initial : "general",
  );
  const [open, setOpen] = useState(true);
  const [deletions, setDeletions] = useState(0);
  return (
    <main
      style={{ blockSize: "100dvh" }}
      className="flex h-screen min-w-0 flex-col bg-background-base text-content"
      data-fixture-deletions={deletions}
      data-fixture-labels={JSON.stringify({
        mcp: t("Add server"),
        newMenu: t("New"),
        providersTab: t("Providers"),
        worktrees: gitText("Create worktree"),
        worktreesTab: gitText("Worktrees"),
        password: t("Set lock password…"),
        account: t("Add account"),
        skill: t("New skill"),
        skillName: t("Skill name"),
        cancel: t("Cancel"),
        delete: t("Delete"),
        theme: t(theme === "light" ? "Light" : "Dark"),
      })}
    >
      {open ? (
        <SettingsView
          section={section}
          anchor={params.get("anchor")}
          cwd={remoteMcpProject?.key ?? "/fixture/settings-project"}
          sessions={[]}
          recents={[{ path: "/fixture/settings-project", openedAt: 1 }]}
          onSelectSection={setSection}
          onClose={() => setOpen(false)}
          onOpenSession={() => {}}
          onArchiveSession={() => {}}
          onDeleteSession={() => {}}
          onRestoreProject={() => {}}
          onDeleteProject={() => setDeletions((count) => count + 1)}
          onOpenWhatsNew={() => {}}
        />
      ) : (
        <button onClick={() => setOpen(true)}>Reopen settings</button>
      )}
      {params.has("voice") && <VoiceAssistantFixture />}
    </main>
  );
}
// `?dialog=1` mounts Settings the way App does: a dialog over a workspace that stays mounted.
function DialogFixture() {
  const [section, setSection] = useState<SettingsSectionId>(
    SETTINGS_SECTIONS.find((entry) => entry.id === initial)?.id ?? "general",
  );
  const [open, setOpen] = useState(false);
  const [retries, setRetries] = useState(0);
  const [draft, setDraft] = useState("");
  const history = params.get("history");
  return (
    <main
      className="flex h-screen min-w-0 bg-background-base text-content"
      data-fixture-retries={retries}
    >
      <nav aria-label="Project rail" className="w-56 shrink-0 border-e border-stroke p-3">
        <button type="button" data-testid="open-settings" onClick={() => setOpen(true)}>
          Settings
        </button>
      </nav>
      <section data-workspace-chrome aria-label="Workspace" className="min-w-0 flex-1 p-4">
        <label>
          Workspace draft
          <input value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>
      </section>
      <WorkspaceSettingsSurface
        presentation="dialog"
        worktreeManagementRequest={null}
        worktreeManagementRevision={0}
        setWorktreeManagementRequest={() => {}}
        onRemoveWorktree={async () => {}}
        settingsOpen={open}
        settingsSection={section}
        settingsAnchor={null}
        notificationProjectPath={null}
        notificationSettingsRequest={0}
        visibleRecents={[{ path: "/fixture/settings-project", openedAt: 1 }]}
        sidebarCwd="/fixture/settings-project"
        sidebarHistory={[]}
        historyFailed={history === "failed"}
        historyPending={history === "pending"}
        onRetryHistory={() => setRetries((count) => count + 1)}
        sessions={[]}
        onCheckWorktreeRemoval={async () => ({ safe: true }) as never}
        onDeleteWorktreeSessions={async () => {}}
        onCloseSettings={() => setOpen(false)}
        onSelectSettingsSection={setSection}
        onOpenArchivedSession={() => {}}
        onArchiveHistorySession={() => {}}
        onDeleteHistorySession={() => {}}
        onRestoreProject={() => {}}
        onRemoveProject={async () => {}}
        onOpenWhatsNew={() => {}}
        collapsedProjectRailMode="compact"
        setCollapsedProjectRailMode={() => {}}
      />
    </main>
  );
}
void Promise.all([
  setLanguagePreference(isLocale(language) ? language : "en"),
  setDomainLanguagePreference("git", "app"),
  setDomainLanguagePreference("technical", "app"),
]).then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {params.has("dropzoneProbe") ? (
        <main style={{ display: "grid", gridTemplateColumns: "repeat(3,176px)", gap: 16 }}>
          <ImageDropZone hasImage={false} busy={false} onChoose={() => {}} />
          <ImageDropZone hasImage busy={false} onChoose={() => {}}>
            Existing image
          </ImageDropZone>
          <ImageDropZone hasImage={false} busy onChoose={() => {}} />
        </main>
      ) : params.has("antigravityVisual") ? (
        <main className="settings-topics p-4">
          <AntigravityAccountSettings embedded />
        </main>
      ) : params.has("collectionMessaging") && !params.has("section") ? (
        <main className="settings-topics p-4">
          <MessagingAccountsCard
            provider="email"
            emptyLabel="No accounts"
            addLabel="Add account"
            describe={(account) => account.identity}
            Form={() => null}
          />
        </main>
      ) : params.has("collectionWorktrees") ? (
        <main className="settings-topics p-4">
          <div className="settings-collection">
            <div className="settings-collection-list" role="list">
              <WorktreeRow
                tree={
                  {
                    path: "/fixture/project-feature",
                    head: "12345678",
                    branch: "feature/settings",
                    dirty: false,
                    unpushed: 0,
                  } as never
                }
                selected={false}
                sessionCount={2}
                identityHint="project-feature"
                onReveal={() => {}}
                onDelete={() => {}}
              />
              <WorkspaceManagedRow
                workspace={
                  {
                    id: "workspace-a",
                    path: "/fixture/managed",
                    owner: { kind: "session", id: "session-a" },
                    branchRef: "refs/heads/feature/managed",
                    state: "active",
                    directoryState: "present",
                    pinned: false,
                  } as never
                }
                title="Managed workspace"
                reviewDisabled={false}
                pinning={false}
                onReview={() => {}}
                onReveal={() => {}}
                pin={{ onToggle: () => {} }}
                remove={{ label: "Delete directory", onRemove: () => {} }}
              />
            </div>
          </div>
        </main>
      ) : params.has("collectionScope") ? (
        <main className="settings-topics p-4">
          <InboxScopeCollection
            label="Projects"
            searchLabel="Search projects"
            items={[
              { id: "one", title: "Product engineering", meta: "ENG" },
              { id: "two", title: "Customer support", meta: "SUP" },
            ]}
            selectedIds={["one"]}
            onChange={() => {}}
            summary={(selected, total) => `${selected} of ${total} selected`}
            emptyLabel="No projects"
            noMatchLabel="No matches"
          />
        </main>
      ) : params.has("backgroundChat") ? (
        <main
          className="chat-pane-background fixed inset-0 isolate"
          data-project-chat-background="false"
          data-session-empty="true"
        >
          <ChatBackgroundMedia path={loadChatBackgroundPath()} />
          <div className="relative grid h-full place-items-center">
            <span>What would you like to build?</span>
          </div>
        </main>
      ) : params.has("backgroundProject") ? (
        <ProjectBackgroundDialog project="/fixture/project" name="Workspace" onClose={() => {}} />
      ) : params.has("modelLimits") ? (
        <ModelLimitsFixture />
      ) : params.get("dialog") === "1" ? (
        <DialogFixture />
      ) : (
        <Fixture />
      )}
      {/* The app mounts this globally (WorkspaceNotices); Settings rows open it. */}
      <FeedbackDialog />
      <AppearanceStudioHost />
    </QueryClientProvider>,
  ),
);
