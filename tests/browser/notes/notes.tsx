import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NotesView } from "../../../src/features/notes/ui/NotesView";
import { SessionNotesPanel } from "../../../src/features/notes/ui/SessionNotesPanel";
import { NoteDraftRecoveryNotice } from "../../../src/features/notes/ui/NoteDraftRecoveryNotice";
import { NoteInputOwner } from "../../../src/features/notes/notesInputOwners";
import { useEffect, useState } from "react";
import { OPEN_NOTE_LIBRARY_EVENT } from "../../../src/features/notes/noteNavigation";
import { setLanguagePreference } from "../../../src/shared/i18n";
import type { Note, NoteUpsert } from "../../../src/features/notes/notes";
import "../../../src/styles/index.css";

// Memory-only bridge. This fixture never reads or writes the owner's notes.
const parameters = new URLSearchParams(location.search);
document.documentElement.classList.toggle("theme-light", parameters.get("theme") === "light");
const count = parameters.get("count") === "1000" ? 1000 : 42;
const padding =
  count === 1000 || parameters.has("long") ? "\n\n" + "Long note paragraph. ".repeat(1100) : "";
const notes: Note[] = Array.from({ length: count }, (_, index) => ({
  id: `note-${index}`,
  slug: `note-${index}`,
  title: index === 0 ? "Release planning" : `Note ${String(index).padStart(2, "0")}`,
  body:
    (index === 0
      ? (parameters.has("heading") ? "# " : "") +
        "Release checklist\n\nWrite the launch summary here.\n\n- [ ] Review changes\n- [ ] Update documentation\n\n```ts\nconst preserve = true;\n```"
      : `Project notes and ideas for item ${index}.`) +
    padding +
    (index === 999 ? "\n\nSearch marker past preview 999." : ""),
  tags: index % 2 ? ["ideas"] : ["release", "todo"],
  sourceCwd:
    index % 3 === 0 ? "G:/Projects/upstream" : index % 3 === 1 ? "G:/Projects/mobile" : undefined,
  sourceSessionId: index === 0 && !parameters.has("empty") ? "fixture-session" : undefined,
  createdAt: Date.now() - index * 120000,
  updatedAt: Date.now() - index * 60000,
}));
let failSave = parameters.has("saveError");
// Synthetic private input for recovery-layout evidence, not a live admission failure.
if (parameters.has("recovery")) {
  const owner = new NoteInputOwner(() => ({
    surface: "retained-draft",
    noteId: notes[0].id,
    canonical: notes[0],
  }));
  const port = owner.observer("title").attach(
    () => ({
      snapshot: {
        source: "inline-edit",
        draft: "Unsubmitted note title",
        committed: notes[0].title,
        editing: true,
        pendingInput: null,
        failed: null,
        error: null,
      },
    }),
    { canClose: () => true, close: () => {} },
  );
  port.unregister();
}
// `command` is the Host method (`notes.get`), as the app sends it.
const calls: { command: string; id?: string; query?: string; bytes?: number }[] = [];
const imagePickerControl = { finish: null as null | (() => void) };
const localHost = {
  id: "fixture-local-host",
  name: "This computer (local sync)",
  localHost: true,
  environmentId: "fixture-local-host",
  endpoint: "http://127.0.0.1:1",
};
type HostParams = {
  note?: NoteUpsert;
  id?: string;
  query?: string;
  fileName?: string;
  noteId?: string;
  offset?: number;
};
// Same bounds as the Host's `notes.list`: bodies cut to a preview, at most 500 notes.
const LIST_LIMIT = 500;
const PREVIEW_CHARS = 500;
// A 1x1 PNG, the bytes `notes.images.read` serves.
const imageBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
async function answerHost(method: string, params: HostParams): Promise<unknown> {
  if (method.startsWith("notes."))
    calls.push({ command: method, id: params.id, query: params.query });
  switch (method) {
    case "notes.list": {
      if (parameters.has("pendingNotes")) return new Promise(() => {});
      if (parameters.has("failedNotes")) throw new Error("Fixture notes unavailable");
      const offset = params.offset ?? 0;
      const result = {
        notes: notes.slice(offset, offset + LIST_LIMIT).map((note) => ({
          ...structuredClone(note),
          body: note.body.slice(0, PREVIEW_CHARS),
          preview: true as const,
        })),
        total: notes.length,
      };
      calls.at(-1)!.bytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;
      return result;
    }
    case "notes.get":
      return structuredClone(notes.find((note) => note.id === params.id) ?? null);
    case "notes.search": {
      const query = String(params.query).toLocaleLowerCase();
      return {
        ids: notes
          .filter((note) =>
            `${note.title} ${note.body} ${note.slug}`.toLocaleLowerCase().includes(query),
          )
          .map((note) => note.id),
      };
    }
    case "notes.upsert": {
      if (failSave) {
        // `saveError=always` keeps failing, as a Host that stays unreachable does.
        failSave = parameters.get("saveError") === "always";
        throw new Error("Fixture save unavailable");
      }
      const index = notes.findIndex((note) => note.id === params.note!.id);
      const saved = {
        ...(index >= 0 ? notes[index] : { createdAt: Date.now(), slug: params.note!.id }),
        ...params.note!,
        title: params.note!.title || "Untitled",
        updatedAt: Date.now(),
      } as Note;
      if (index >= 0) notes[index] = saved;
      else notes.unshift(saved);
      return structuredClone(saved);
    }
    case "notes.delete": {
      const index = notes.findIndex((note) => note.id === params.id);
      if (index >= 0) notes.splice(index, 1);
      return { deleted: true };
    }
    case "notes.images.save":
      return {
        name: params.fileName,
        markdownPath: `note-assets/${params.noteId}/${params.fileName}`,
      };
    case "notes.images.read":
      return { mimeType: "image/png", dataBase64: imageBase64 };
    default:
      return null;
  }
}
Object.assign(window, {
  // `localHostRequest` refuses to run outside the native shell.
  isTauri: true,
  imagePickerControl,
  notesFixture: notes,
  notesFixtureCalls: calls,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      if (command === "plugin:dialog|open") {
        return new Promise<null>((resolve) => {
          imagePickerControl.finish = () => resolve(null);
        });
      }
      // The app reaches this computer's Host through `remote_request`, like a remote machine.
      if (command === "local_host_connect") return localHost;
      if (command === "remote_machines") return [localHost];
      if (command === "remote_request" && args.machineId === localHost.id)
        return answerHost(String(args.method), (args.params ?? {}) as HostParams);
      if (command === "plugin:event|listen") return 1;
      if (command.includes("is_maximized") || command.includes("is_fullscreen")) return false;
      return null;
    },
  },
});
await setLanguagePreference(
  new URLSearchParams(location.search).get("lang") === "tr" ? "tr" : "en",
);
function Fixture() {
  const [panel, setPanel] = useState(parameters.has("panel"));
  useEffect(() => {
    const open = () => setPanel(false);
    window.addEventListener(OPEN_NOTE_LIBRARY_EVENT, open);
    return () => window.removeEventListener(OPEN_NOTE_LIBRARY_EVENT, open);
  }, []);
  // `closable` lets a spec leave Notes (and come back), as navigating elsewhere in the app does.
  const closable = parameters.has("closable");
  const [open, setOpen] = useState(true);
  if (panel) return <SessionNotesPanel sessionId="fixture-session" cwd="G:/Projects/upstream" />;
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Open Notes
      </button>
    );
  return (
    <>
      {closable ? (
        <button type="button" onClick={() => setOpen(false)}>
          Leave Notes
        </button>
      ) : null}
      <NotesView
        besideRail
        cwd="G:/Projects/upstream"
        recents={[
          { path: "G:/Projects/upstream", openedAt: 2 },
          { path: "G:/Projects/mobile", openedAt: 1 },
        ]}
        onClose={() => {}}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <div
      style={{ blockSize: "100dvh", display: "flex", background: "var(--color-background-base)" }}
    >
      <Fixture />
      <NoteDraftRecoveryNotice />
    </div>
  </QueryClientProvider>,
);
