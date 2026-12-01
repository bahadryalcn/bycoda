import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceRecoveryDialog } from "../../../src/app/workspace/layout/WorkspaceRecoveryDialog";
import { useEditorDraftRecovery } from "../../../src/app/workspace/files/useEditorDraftRecovery";
import { useOpenRecoveredEditorDraft } from "../../../src/app/workspace/files/useOpenRecoveredEditorDraft";
import { useRecoveryControl } from "../../../src/app/workspace/layout/useRecoveryControl";
import { FileEditor } from "../../../src/features/files/ui/FileEditor";
import { SurfaceTabs } from "../../../src/features/workspace/ui/SurfaceTabs";
import {
  newEditorWorkspaceTab,
  newFileTab,
  type WorkspaceTab,
} from "../../../src/features/workspace/model/layout";
import { createEditorDraftHost, type FixtureDraft } from "../support/editorDraftHost";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { Button } from "../../../src/shared/ui/Button";
import "../../../src/styles/index.css";

// The Host editor drafts and the filesystem below are FAKE. Components/hooks above
// are production code; this fixture does not start a Host, Native app or provider.
const query = new URLSearchParams(location.search);
localStorage.setItem("bycoda.autosave", query.has("autosave") ? "1" : "0");
localStorage.setItem("bycoda.formatOnSave", "0");
const filePath = "C:\\fixture\\notes.txt";
const cwd = "C:\\fixture";
const initialDocument = "55555555-5555-4555-8555-555555555555";
const baseline = "Original disk text\r\nSecond line\r\n";
const sourceText = "Recovered unsaved text\nİstanbul 漢🦀\n";
// Over an hour old (clear of the minute-rounded clock), so its row is told apart from drafts
// this page writes now.
const draftedAt = Date.now() - 5_400_000;
const makeDraft = (payload: FixtureDraft["payload"]): FixtureDraft => ({
  payload,
  hidden: false,
  updatedAt: draftedAt,
});
let source = makeDraft({
  documentId: "previous-document",
  path: filePath,
  text: sourceText,
  eol: "crlf",
  diskBaseline: baseline,
  revision: 3,
});
const originalSource = structuredClone(source);
let disk: string | null =
  query.get("disk") === "missing"
    ? null
    : query.get("disk") === "changed"
      ? "Externally changed disk\r\n"
      : baseline;
const writes: Array<{ path: string; content: string }> = [];
const puts: Array<{ documentId: string; revision: number; text: string }> = [];
const putRequests: Array<{ documentId: string; revision: number }> = [];
const reports: Array<Record<string, unknown>> = [];
let holdTarget = query.has("hold-target");
let releasePut: (() => void) | undefined;
let failTargetAck = query.has("lost-ack");
let failedReconciliationReads = 0;
let currentTabs: WorkspaceTab[] = [];
let currentDirty: string[] = [];
let selectedTab = "";
const known = new Set([initialDocument]);
const drafts = createEditorDraftHost({
  beforeRead(documentId) {
    if (!known.has(documentId) && failedReconciliationReads > 0) {
      failedReconciliationReads--;
      throw new Error("Fixture reconciliation temporarily unavailable");
    }
  },
  async beforePut({ documentId, revision }) {
    putRequests.push({ documentId, revision });
    if (!known.has(documentId) && holdTarget)
      await new Promise<void>((resolve) => {
        releasePut = resolve;
      });
  },
  afterPut({ documentId, revision, text }) {
    puts.push({ documentId, revision, text });
    if (!known.has(documentId) && failTargetAck) {
      failTargetAck = false;
      failedReconciliationReads = 1;
      throw new Error("Fixture lost committed target ACK");
    }
  },
  cleared: ({ documentId, revision }) => reports.push({ documentId, revision }),
});
function seed(draft: FixtureDraft) {
  known.add(draft.payload.documentId);
  drafts.rows.set(draft.payload.documentId, draft);
}
seed(source);
if (query.has("catalog")) {
  for (const [documentId, path, text] of [
    ["worktree-notes", "C:\\fixture\\worktrees\\docs-refresh\\README.md", sourceText],
    ["disk-copy", "C:\\fixture\\project\\.gitignore", "Original disk text\nSecond line\n"],
  ])
    seed(makeDraft({ ...source.payload, documentId, path, text }));
}
const controls = {
  snapshot: () =>
    structuredClone({
      disk,
      writes,
      puts,
      putRequests,
      reports,
      source,
      originalSource,
      rows: [...drafts.rows.values()],
      tabs: currentTabs,
      dirty: currentDirty,
      selectedTab,
      held: !!releasePut,
      initialDocument,
      filePath,
    }),
  setTheme: (light: boolean) => applyThemePreference(light ? "light" : "dark"),
  releasePut() {
    holdTarget = false;
    releasePut?.();
    releasePut = undefined;
  },
  async advanceSource() {
    source = makeDraft({
      ...source.payload,
      text: "Updated source revision\nDo not use the old catalog receipt\n",
      revision: source.payload.revision + 1,
    });
    seed(source);
  },
};
Object.assign(globalThis, { isTauri: true });
Object.assign(window, {
  editorRecoveryFixture: controls,
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "editor-recovery-fixture" },
      currentWebview: { label: "editor-recovery-fixture" },
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command: string, args: Record<string, any> = {}) => {
      const answer = drafts.answer(command, args);
      if (answer !== undefined) return answer;
      if (command === "read_text_file") {
        if (args.path !== filePath) throw new Error("Fixture path unavailable");
        if (disk === null) throw new Error("Fixture file is missing");
        return disk;
      }
      if (command === "write_text_file") {
        if (args.path !== filePath) throw new Error("Fixture path unavailable");
        disk = args.content;
        writes.push({ path: args.path, content: args.content });
        return;
      }
      if (command === "stat_files")
        return (args.paths as string[]).map((path) => ({
          path,
          mtimeMs: 1,
          size: disk?.length ?? 0,
          isDir: false,
        }));
      if (command === "plugin:event|listen") return 1;
      if (command === "plugin:event|unlisten") return;
      return [];
    },
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
});
applyThemePreference(query.has("light") ? "light" : "dark");
const initialFile = { ...newFileTab(filePath, cwd), id: initialDocument };
const initialWorkspace = newEditorWorkspaceTab(initialFile);

function Fixture() {
  const [tabs, setTabs] = useState([initialWorkspace]);
  const tabsRef = useRef(tabs);
  const [active, setActive] = useState(initialWorkspace.id);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState(false);
  const [, setTerminalFocused] = useState(false);
  const [, setComposerFocused] = useState(false);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    currentTabs = tabs;
    currentDirty = [...dirty];
    selectedTab = active;
  }, [tabs, dirty, active]);
  const opener = useOpenRecoveredEditorDraft({
    tabsRef,
    setTabs,
    insertBesideActive: (previous, tab) => [...previous, tab],
    activateTab: setActive,
    setActiveTabId: setActive,
    setProjectTerminalFocused: setTerminalFocused,
    setComposerFocused,
    allowPath: (path) => path === filePath,
  });
  const recovery = useEditorDraftRecovery({
    allowPath: (path) => path === filePath,
    isTargetOpen: (id) =>
      tabsRef.current.some((tab) =>
        tab.editorPanes.some((pane) => pane.files.some((file) => file.id === id)),
      ),
    onOpen: async (prepared) => {
      await opener.openRecoveredEditorDraft(prepared, cwd);
      setDialog(false);
    },
  });
  const recoveryControl = useRecoveryControl({
    toolWindow: null,
    windowTransfer: null,
    recoveryCount: 0,
    editorDraftCount: recovery.records.filter(
      (record) =>
        record.state === "retained" && record.serializedTextDigest !== record.baselineDigest,
    ).length,
    editorDraftAvailable: recovery.available,
    setRecoveryOpen: setDialog,
    clearRecoveredSessions: async () => {},
  });
  return (
    <main className="flex h-dvh min-w-0 flex-col bg-(--ui-surface) text-content">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-stroke p-2">
        {recoveryControl}
        <span className="text-ui-caption text-(--ui-text-secondary)">
          Fixture: Host drafts and disk are fake; no conversation journal.
        </span>
      </header>
      <nav
        aria-label="Workspace documents"
        className="flex shrink-0 gap-1 border-b border-stroke p-1"
      >
        {tabs.map((tab) => (
          <Button
            key={tab.id}
            variant={tab.id === active ? "secondary" : "ghost"}
            aria-pressed={tab.id === active}
            onClick={() => setActive(tab.id)}
          >
            {tab.id === initialWorkspace.id ? "Existing document" : "Recovered copy"}
          </Button>
        ))}
      </nav>
      {tabs.map((tab) => {
        const pane = tab.editorPanes[0];
        return (
          <section
            key={tab.id}
            data-workspace={tab.id === initialWorkspace.id ? "existing" : "recovered"}
            className={tab.id === active ? "flex min-h-0 flex-1 flex-col" : "hidden"}
          >
            <SurfaceTabs
              files={pane.files}
              activeFileId={pane.activeFileId}
              dirtyFileIds={dirty}
              fileErrorCounts={new Map()}
              onSelectFile={() => {}}
              onCloseFile={() => {}}
              onCloseOtherFiles={() => {}}
              onReorder={() => {}}
            />
            {pane.files.map((file) => (
              <div key={file.id} className="min-h-0 flex-1">
                <FileEditor
                  documentId={file.id}
                  path={file.path}
                  cwd={cwd}
                  active={tab.id === active}
                  shown={tab.id === active}
                  recoveredEditorDraft={file.recoveredEditorDraft}
                  onDirtyChange={(_path, changed) =>
                    setDirty((previous) => {
                      if (previous.has(file.id) === changed) return previous;
                      const next = new Set(previous);
                      if (changed) next.add(file.id);
                      else next.delete(file.id);
                      return next;
                    })
                  }
                />
              </div>
            ))}
          </section>
        );
      })}
      {dialog ? (
        <WorkspaceRecoveryDialog
          recovery={null}
          sessions={[]}
          remoteSessions={[]}
          editorDraftRecovery={recovery}
          editorDraftRecords={recovery.records}
          onClose={() => setDialog(false)}
          onOpen={async () => {
            throw new Error("No conversation fixture exists");
          }}
          onRemove={async () => {}}
        />
      ) : null}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
