import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentMarkdown } from "../../../src/features/sessions/ui/AgentMarkdown";
import { documentKind } from "../../../src/features/files/model/documentViewer";
import { rememberRemoteSession } from "../../../src/features/connections/model/connections";
import { setRemoteCommandRunner } from "../../../src/platform/tauri/fs";
import { TranscriptSessionId } from "../../../src/features/sessions/ui/TranscriptSessionId";
import { useTranscriptImageOpen } from "../../../src/features/sessions/ui/TranscriptImagePreview";
import "../../../src/styles/index.css";

const cwd = "G:/Projects/Acme/UI DEVELOPMENTS/ui-tests";
const directory = `${cwd}/investor-deck`;
const name = "Acme-Observer-Yatirimci-Sunumu";
const indexed = { name: "indexed.ts", path: `${cwd}/src/indexed.ts`, relative: "src/indexed.ts" };
const testFiles = ["note", "question", "model-chip", "new-chat", "editor", "composer"].map(
  (name) => `src/features/workspace/${name}.test.ts`,
);
const existing = new Set([
  ...["html", "pdf", "docx"].map((extension) => `${directory}/${name}.${extension}`),
  ...testFiles.map((path) => `${cwd}/${path}`),
  indexed.path,
]);
const query = new URLSearchParams(location.search);
const remoteImages = query.has("remoteImages");
const machine = { id: "fixture-machine", environmentId: "fixture-env", name: "Fixture PC" };
const remoteCwd = `remote://${machine.environmentId}/C:/repo`;
const images = new Map<string, string>();
if (remoteImages) {
  rememberRemoteSession("fixture-tab", "fixture-session");
  for (const [index, color] of ["#305478", "#665077", "#3e715f", "#78533d", "#62707f"].entries()) {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "white";
    context.font = "28px system-ui";
    context.fillText(`Test image ${index + 1}`, 30, 50);
    images.set(
      `C:/Windows/Web/Wallpaper/img${index + 10}.jpg`,
      canvas.toDataURL("image/jpeg").split(",")[1],
    );
  }
  setRemoteCommandRunner(async (command) => {
    if (command === "read_binary_file" || command === "stat_files" || command === "browse_dir")
      throw new Error("Path is outside this machine’s projects");
    return [];
  });
}
document.documentElement.classList.toggle("theme-light", query.get("theme") === "light");
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "fixture" }, currentWebview: { label: "fixture" } },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (
      command: string,
      args?: {
        paths?: string[];
        method?: string;
        params?: { path?: string; sessionId?: string; offset?: number };
        expectedEnvironmentId?: string;
      },
    ) => {
      if (remoteImages && command === "remote_machines") return [machine];
      if (remoteImages && command === "remote_request" && args?.method === "attachments.read") {
        const data = images.get(args.params?.path ?? "");
        if (
          !data ||
          args.params?.sessionId !== "fixture-session" ||
          args.params.offset !== 0 ||
          args.expectedEnvironmentId !== machine.environmentId
        ) {
          throw new Error("This file is not named in the conversation.");
        }
        const size = atob(data).length;
        return { data, size, offset: size };
      }
      if (command === "plugin:event|listen") return 1;
      if (command === "stat_files" || command === "inspect_paths") {
        return (args?.paths ?? []).map((path) => ({
          path,
          mtimeMs: existing.has(path) ? 1 : null,
          isDir: path === directory,
        }));
      }
      if (command === "list_project_files") return [indexed];
      if (command === "list_dir") return [];
      return null;
    },
  },
});

const text = [
  "Sunumu üç formatta hazırladım; hepsi `ui-tests/investor-deck/` klasöründe:",
  "",
  `- \`${name}.html\` — 19 slaytlık, tek dosya.`,
  `- \`${name}.pdf\` — aynı 19 slayt, 16:9 sayfa düzeninde.`,
  `- \`${name}.docx\` — 20 sayfalık A4 belge.`,
  "- `indexed.ts`",
  "- `missing.pdf`",
  "- [missing.docx](missing.docx)",
  "- `missing.zip`",
  `- \`pnpm test -- ${testFiles.join(" ")}\``,
].join("\n");

function Fixture() {
  const [opened, setOpened] = useState("");
  const [openCount, setOpenCount] = useState(0);
  return (
    <main style={{ maxWidth: 960, margin: "32px auto", padding: 24 }}>
      <h1 style={{ fontSize: 18, marginBottom: 24 }}>Generated file links · isolated fixture</h1>
      <AgentMarkdown
        text={text}
        cwd={cwd}
        localMedia
        onOpenFile={(path) => {
          setOpened(path);
          setOpenCount((count) => count + 1);
        }}
      />
      <section
        aria-label="File open dispatch"
        style={{
          marginTop: 32,
          padding: 16,
          background: "var(--ui-surface)",
          overflowWrap: "anywhere",
        }}
      >
        <p>Opened path</p>
        <output data-testid="opened-path">{opened || "Choose a file"}</output>
        <output className="sr-only" data-testid="open-count" aria-label="Open count">
          {openCount}
        </output>
        {opened && <p data-testid="viewer-kind">Viewer: {documentKind(opened) ?? "html"}</p>}
      </section>
      <p style={{ marginTop: 24 }}>
        Filesystem metadata is mocked. This checks real Markdown interaction and dispatch; it does
        not launch the installed app or parse document bytes.
      </p>
    </main>
  );
}

const remoteLabels = [
  "Mavi kıvrımlar",
  "Mor ışık halkası",
  "Renkli cam formlar",
  "Göl manzarası",
  "Açık mavi katmanlar",
];

function RemoteImageFixture() {
  const open = useTranscriptImageOpen(remoteCwd, () => {}, "fixture-tab");
  const text = [...images.keys()]
    .map((path, index) => `![${remoteLabels[index] ?? `Görsel ${index + 1}`}](${path})`)
    .join("\n\n");
  return (
    <main style={{ maxWidth: 760, margin: "32px auto", padding: 24 }}>
      <TranscriptSessionId.Provider value="fixture-tab">
        <div data-selectable-agent-response="windows-images" onClickCapture={open.noteClick}>
          <AgentMarkdown text={text} cwd={remoteCwd} localMedia onOpenFile={open.open} />
        </div>
        {open.preview}
      </TranscriptSessionId.Provider>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  remoteImages ? <RemoteImageFixture /> : <Fixture />,
);
