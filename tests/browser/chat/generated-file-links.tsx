import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentMarkdown } from "../../../src/features/sessions/ui/AgentMarkdown";
import { documentKind } from "../../../src/features/files/model/documentViewer";
import { replaceZipEntry } from "../../../src/features/files/model/zipArchive";
import { createUdfArchiveFromXml } from "../../../src/features/files/model/udfDocument";
import { DocumentView } from "../../../src/features/files/ui/DocumentView";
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
const udfDemo = query.has("udf");
const wordDemo = query.has("docx");
const udfDir = `${cwd}/Güncel`;
const udfFileName = "A25-Y3 Ek Bilirkişi Raporuna İtiraz v5 07.12.26.udf";
const udfPath = `${udfDir}/${udfFileName}`;
if (udfDemo) existing.add(udfPath);

function buildFixtureUdf(): Uint8Array {
  const l0 = "T.C.\n";
  const l1 = "GAZİANTEP 7. İŞ MAHKEMESİNE\n";
  const l2 = "DOSYA NO: 2023/419 E.\n";
  const l3 =
    "Ek bilirkişi raporuna karşı itirazlarımızı ve yeni hesaplama taleplerimizi sunarız.\n";
  const l4 = "Hücre 1: Hesaplama Özeti\n";
  const l5 = "Hücre 2: 08.12.2026\n";
  const content = `${l0}${l1}${l2}${l3}${l4}${l5}`;
  let o = 0;
  const next = (s: string) => {
    const start = o;
    o += s.length;
    return `startOffset="${start}" length="${s.length}"`;
  };
  const xml = `<?xml version="1.0" encoding="UTF-8" ?>
<template format_id="1.8">
  <content><![CDATA[${content}]]></content>
  <properties><pageFormat mediaSizeName="1" leftMargin="42.5" rightMargin="42.5" topMargin="42.5" bottomMargin="42.5" paperOrientation="1" /></properties>
  <elements resolver="hvl-default">
    <paragraph Alignment="1"><content ${next(l0)} family="Times New Roman" size="12" bold="true" /></paragraph>
    <paragraph Alignment="1"><content ${next(l1)} family="Times New Roman" size="12" bold="true" /></paragraph>
    <paragraph Alignment="0"><content ${next(l2)} family="Times New Roman" size="12" bold="true" underline="true" /></paragraph>
    <paragraph Alignment="3"><content ${next(l3)} family="Times New Roman" size="12" /></paragraph>
    <table columnCount="2" columnSpans="240,240" border="borderCell">
      <row rowType="dataRow">
        <cell><paragraph Alignment="0"><content ${next(l4)} family="Times New Roman" size="12" /></paragraph></cell>
        <cell><paragraph Alignment="2"><content ${next(l5)} family="Times New Roman" size="12" /></paragraph></cell>
      </row>
    </table>
  </elements>
  <styles><style name="hvl-default" family="Times New Roman" size="12" /></styles>
</template>`;
  return createUdfArchiveFromXml(xml, [{ name: "sign.sgn", data: new Uint8Array([1, 2, 3]) }]);
}

function buildFixtureDocx() {
  const zip = new Uint8Array(22);
  new DataView(zip.buffer).setUint32(0, 0x06054b50, true);
  return replaceZipEntry(
    zip,
    "word/document.xml",
    new TextEncoder().encode(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word preview</w:t></w:r></w:p></w:body></w:document>',
    ),
  );
}

let documentBytes: Uint8Array = wordDemo ? buildFixtureDocx() : buildFixtureUdf();
function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return btoa(out);
}
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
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
      if (command === "read_binary_file" && (udfDemo || wordDemo)) {
        return bytesToBase64(documentBytes);
      }
      if (command === "write_binary_file" && (udfDemo || wordDemo)) {
        const data = (args as { dataBase64?: string } | undefined)?.dataBase64;
        if (data) documentBytes = base64ToBytes(data);
        return null;
      }
      if (command === "stat_files" || command === "inspect_paths") {
        return (args?.paths ?? []).map((path) => {
          const clean = path.replace(/\/+$/, "");
          const isDir = clean === directory || clean === udfDir;
          return {
            path,
            mtimeMs: existing.has(path) || isDir ? 1 : null,
            isDir,
          };
        });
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

function UdfFixture() {
  const [opened, setOpened] = useState<string>("");
  const udfReply = [
    `Dosyalar (\`${udfDir}/\`):`,
    "",
    `- \`${udfFileName}\` : sunulacak belge budur.`,
  ].join("\n");
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-(--ui-ground) text-content">
      <div className="min-w-0 flex-1 overflow-auto border-r border-stroke p-6">
        <AgentMarkdown
          text={udfReply}
          cwd={cwd}
          localMedia
          onOpenFile={(path) => setOpened(path)}
        />
      </div>
      <div className="min-w-0 flex-1 overflow-hidden">
        {opened ? (
          <DocumentView path={opened} cwd={cwd} />
        ) : (
          <div className="grid h-full place-items-center text-(--ui-text-muted)">
            Select a UDF file
          </div>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  wordDemo ? (
    <div className="h-screen">
      <DocumentView path={`${directory}/${name}.docx`} cwd={cwd} />
    </div>
  ) : udfDemo ? (
    <UdfFixture />
  ) : remoteImages ? (
    <RemoteImageFixture />
  ) : (
    <Fixture />
  ),
);
