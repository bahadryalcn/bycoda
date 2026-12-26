import { useState } from "react";
import { createRoot } from "react-dom/client";
import { version as appVersion } from "../../../package.json";
import { GithubStarPrompt } from "../../../src/app/shell/GithubStarPrompt";
import { SidebarUpdateFooter } from "../../../src/app/shell/SidebarUpdate";
import { UpdateReleaseNotes } from "../../../src/app/shell/UpdateReleaseNotes";
import { SidebarAccountFooter } from "../../../src/app/shell/SidebarAccountFooter";
import { RailAction } from "../../../src/app/shell/RailAction";
import { RailToolGroup } from "../../../src/app/shell/RailToolGroup";
import { VoiceLauncher } from "../../../src/features/voice/ui/companion/VoiceLauncher";
import { snoozeUpdatePrompt } from "../../../src/app/model/updatePrompt";
import { setAppUpdateSnapshot } from "../../../src/app/model/useAppUpdater";
import { languageReady } from "../../../src/shared/i18n";
import { Button } from "../../../src/shared/ui/Button";
import { ButtonGroup } from "../../../src/shared/ui/ButtonGroup";
import { ConfirmDialog } from "../../../src/shared/ui/ConfirmDialog";
import { UpdateImpactDetails } from "../../../src/features/connections/ui/UpdateImpact";
import { setMachineUpdates } from "../../../src/features/connections/model/machineUpdates";
import {
  Clock,
  FolderTree,
  Inbox,
  LayoutGrid,
  PanelLeft,
  Search,
} from "../../../src/shared/ui/icons";
import "../../../src/styles/index.css";

// Real product components, browser-local state, and mocked native operations only.
const params = new URLSearchParams(location.search);
snoozeUpdatePrompt();
// A download that is already running; the fixture never starts a native install.
if (params.has("downloading"))
  setAppUpdateSnapshot({
    phase: "downloading",
    currentVersion: appVersion,
    availableVersion: appVersion.replace(/\d+$/, (patch) => String(Number(patch) + 1)),
    progress: 42,
  });

const machineState = params.get("machines");
if (machineState)
  setMachineUpdates([
    { environmentId: "studio", name: "Studio Mac", state: "updated" },
    machineState !== "running"
      ? {
          environmentId: "build",
          name: "Build server",
          state: "failed",
          error: "Host installer exited with code 1: disk quota exceeded",
          needsSignIn: machineState === "sign-in",
        }
      : { environmentId: "build", name: "Build server", state: "updating" },
    { environmentId: "laptop", name: "Office laptop", state: "offline" },
  ]);

const railTools = [
  { id: "servers", label: "Servers", icon: <PanelLeft className="icon-sm" /> },
  { id: "inbox", label: "Inbox", icon: <Inbox className="icon-sm" />, dot: "New items" },
  { id: "tasks", label: "Tasks", icon: <LayoutGrid className="icon-sm" /> },
  { id: "search", label: "Search", icon: <Search className="icon-sm" /> },
];

/** The joined workspace tools on the rail ground, with one selected tool. */
function ToolsFixture() {
  const [active, setActive] = useState("inbox");
  return (
    <main className="update-fixture" data-update-footer-fixture>
      <h1>Workspace tools</h1>
      <p>Browser fixture: joined rail tools with one selected tool.</p>
      <aside
        className="update-account-rail bycoda-project-rail"
        aria-label="Workspace tools specimen"
      >
        <nav className="bycoda-rail-tools" aria-label="Workspace tools">
          <RailToolGroup
            label="Workspace tools"
            tools={railTools.map((tool) => ({
              ...tool,
              active: tool.id === active,
              onSelect: () => setActive(tool.id),
            }))}
          />
        </nav>
      </aside>
    </main>
  );
}

function Fixture() {
  if (params.has("impact")) return <UpdateImpactFixture />;
  if (params.has("tools")) return <ToolsFixture />;
  return <UpdateFixture />;
}

function UpdateImpactFixture() {
  const kind = params.get("impact");
  const withNotes = kind === "app-notes";
  const target =
    kind === "ssh"
      ? { machineId: "remote" }
      : kind === "host" || kind === "loading" || kind === "error"
        ? ("local-host" as const)
        : ("app" as const);
  const sampleNotes = [
    "### Added",
    "",
    "- Source Control shows checks for the current branch's pull request above the commit graph.",
    "- Usage shows Antigravity quota information.",
    "",
    "### Changed",
    "",
    "- Bundled Bykit updated to 0.4.1 (multi-file `read`, `refs`, `deps` and `diff A..B`).",
    "- Merged worktrees are cleaned up automatically when their retention policy allows it.",
    "",
    "### Fixed",
    "",
    "- All sessions stays open when selected and recovers sessions with no project.",
  ].join("\n");
  return (
    <ConfirmDialog
      request={{
        title:
          kind === "ssh"
            ? "Update Host on Studio Mac?"
            : kind === "host"
              ? "Update bycoda on this computer now?"
              : "Update available",
        message: withNotes
          ? "bycoda 0.8.0 is available (you have 0.7.50)."
          : "Browser fixture · bycoda 0.8.0",
        size: withNotes ? "md" : undefined,
        height: withNotes ? "tall" : undefined,
        danger: true,
        confirmLabel: kind === "host" || kind === "ssh" ? "Stop and update" : "Install and restart",
        body: (
          <>
            <UpdateImpactDetails
              target={target}
              failed={kind === "error"}
              rows={
                kind === "error" || kind === "loading"
                  ? undefined
                  : [
                      {
                        id: "local",
                        name: "Work PC",
                        local: true,
                        affected: kind !== "ssh",
                        running: kind === "idle" || withNotes ? 0 : 3,
                        desktopRunning: kind === "idle" || withNotes ? 0 : 1,
                      },
                      {
                        id: "remote",
                        name: "Studio Mac",
                        local: false,
                        affected: kind === "ssh" || kind === "app",
                        running: kind === "idle" || withNotes ? 0 : 2,
                        desktopRunning: 0,
                      },
                      {
                        id: "offline",
                        name: "Offline laptop",
                        local: false,
                        affected: kind === "app",
                        running: null,
                        desktopRunning: null,
                      },
                    ]
              }
            />
            {withNotes ? <UpdateReleaseNotes notes={sampleNotes} /> : null}
          </>
        ),
      }}
      onSettle={() => {}}
    />
  );
}

function UpdateFixture() {
  const [clicks, setClicks] = useState(0);
  if (params.has("account")) {
    const compact = params.has("compact");
    return (
      <main className="update-fixture" data-update-footer-fixture>
        <h1>Account footer</h1>
        <p>Browser fixture: account, update and repository operations are mocked.</p>
        <aside
          className="update-account-rail bycoda-project-rail"
          data-account-fixture-rail
          data-compact={compact || undefined}
          style={params.has("narrow") ? { inlineSize: 200 } : undefined}
          aria-label="Account footer specimen"
        >
          <div className="update-account-brand">
            <img src="/brand/bycoda/app-icon.svg" alt="bycoda" />
          </div>
          <nav className="bycoda-rail-tools" aria-label="Workspace tools">
            <RailAction
              label="Sidebar"
              icon={PanelLeft}
              onClick={() => setClicks((value) => value + 1)}
            />
            <RailAction
              label="Search"
              icon={Search}
              onClick={() => setClicks((value) => value + 1)}
            />
            <RailAction
              label="Inbox"
              icon={Inbox}
              onClick={() => setClicks((value) => value + 1)}
            />
            <RailAction
              label="Workspace"
              icon={LayoutGrid}
              onClick={() => setClicks((value) => value + 1)}
            />
            <RailAction
              label="Working"
              icon={Clock}
              onClick={() => setClicks((value) => value + 1)}
            />
            <RailAction
              label="Projects"
              icon={FolderTree}
              onClick={() => setClicks((value) => value + 1)}
            />
          </nav>
          <nav className="bycoda-rail-tools bycoda-rail-tools--footer" aria-label="Account">
            <SidebarAccountFooter
              compact={compact}
              onOpenSettings={() => setClicks((value) => value + 1)}
            />
          </nav>
        </aside>
        <VoiceLauncher
          ref={null}
          visual="orb"
          name={params.get("name") ?? "Emir"}
          avatar={undefined}
          state="off"
          onOpen={() => setClicks((value) => value + 1)}
        />
      </main>
    );
  }
  return (
    <main className="update-fixture" data-update-footer-fixture>
      <h1>Update footer</h1>
      <p>Browser fixture: native update and repository actions are mocked.</p>
      <aside className="update-fixture-rail" aria-label="Update footer specimen">
        {params.has("prompt") ? (
          <GithubStarPrompt version={params.get("version") ?? appVersion} />
        ) : (
          <SidebarUpdateFooter />
        )}
      </aside>
      <section className="update-fixture-specimen" aria-label="Shared group specimen">
        <ButtonGroup aria-label="Representative actions">
          <Button variant="ghost" motion="none" onClick={() => setClicks((value) => value + 1)}>
            Enabled action
          </Button>
          <Button variant="ghost" motion="none" disabled>
            Disabled action
          </Button>
          <Button variant="ghost" motion="none" loading loadingLabel="Working">
            Pending action
          </Button>
        </ButtonGroup>
      </section>
      <output className="update-fixture-output" data-fixture-clicks>
        {clicks}
      </output>
    </main>
  );
}

void languageReady.then(() => createRoot(document.getElementById("root")!).render(<Fixture />));
