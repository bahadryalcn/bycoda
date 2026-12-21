import { AttachmentTokenText } from "../../../src/features/sessions/ui/AttachmentTokenText";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AttachmentChip } from "../../../src/features/sessions/ui/AttachmentChip";
import { GeneratedImage } from "../../../src/features/sessions/ui/GeneratedImage";
import { AgentMarkdown } from "../../../src/features/sessions/ui/AgentMarkdown";
import { ToolDiffPreview } from "../../../src/features/sessions/ui/ToolDiffPreview";
import { UserTextPreview } from "../../../src/features/sessions/ui/UserTextPreview";
import { UserLinkPreview } from "../../../src/features/sessions/ui/UserLinkPreview";
import { mockIPC } from "@tauri-apps/api/mocks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { pullRequestKeys } from "../../../src/features/pull-requests/public/panel";
import { fixturePullRequestDetail } from "../support/pullRequestHost";
import type { Attachment } from "../../../src/features/sessions/model/session";
import { parseStandaloneHttpUrl } from "../../../src/features/sessions/model/userHttpLink";
import "../../../src/styles/index.css";

const reads: Record<string, number> = {};
Object.assign(window, { artifactFormatReads: reads });

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function attachment(name: string, mimeType: string, bytes: Uint8Array): Attachment {
  const data = base64(bytes);
  reads[name] = 0;
  return {
    id: name,
    name,
    kind: "file",
    mimeType,
    size: bytes.byteLength,
    // An opaque path exercises the display name's format instead of the disk suffix.
    path: `/fixture-host/attachments/${name.split(".")[0]}`,
    loadPreview: async () => {
      reads[name]++;
      return data;
    },
  };
}

/** An owned, deterministic one-page parser fixture; offsets are ASCII byte offsets. */
function pdfBytes(): Uint8Array {
  const stream =
    "BT /F1 22 Tf 50 230 Td (PDF preview verified) Tj 0 -38 Td /F1 12 Tf (Owned browser integration fixture) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

async function workbookBytes(): Promise<Uint8Array> {
  const { utils, write } = await import("xlsx");
  const book = utils.book_new();
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet([
      ["Name", "Result"],
      ["Workbook marker", "Verified"],
    ]),
    "Overview",
  );
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet([
      ["Metric", "Value"],
      ["Answer", 42],
    ]),
    "Metrics",
  );
  return new Uint8Array(write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

function recorderMime(): string | undefined {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  )
    return undefined;
  return ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find((mime) =>
    MediaRecorder.isTypeSupported(mime),
  );
}

async function recordVideo(mimeType: string): Promise<Attachment> {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const context = canvas.getContext("2d")!;
  const stream = canvas.captureStream(12);
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  let frame = 0;
  const paint = () => {
    context.fillStyle = frame % 2 ? "#183f64" : "#274b34";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#ffffff";
    context.font = "24px sans-serif";
    context.fillText("Owned playback fixture", 22, 72);
    context.font = "16px sans-serif";
    context.fillText(`Frame ${frame++}`, 22, 110);
  };
  paint();
  const timer = window.setInterval(paint, 80);
  try {
    await new Promise<void>((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error("Fixture recorder failed"));
      recorder.start();
      window.setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop();
      }, 1_000);
    });
    const blob = new Blob(chunks, { type: mimeType });
    return attachment(
      mimeType.includes("mp4") ? "playback.mp4" : "playback.webm",
      mimeType.split(";")[0],
      new Uint8Array(await blob.arrayBuffer()),
    );
  } finally {
    window.clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
  }
}

function Fixture() {
  const [documents, setDocuments] = useState<Attachment[]>([]);
  const [video, setVideo] = useState<Attachment>();
  const [recording, setRecording] = useState(false);
  const [recordError, setRecordError] = useState<string>();
  const [support, setSupport] = useState(recorderMime() ? "available" : "unsupported");
  useEffect(() => {
    let cancelled = false;
    void workbookBytes().then((bytes) => {
      if (!cancelled)
        setDocuments([
          attachment("proof.pdf", "application/pdf", pdfBytes()),
          attachment(
            "proof.xlsx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            bytes,
          ),
        ]);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <main className="min-h-dvh bg-background-base p-8 text-content" data-recorder-support={support}>
      <h1 className="text-xl font-medium">Attachment format integration</h1>
      <p className="py-3 text-sm text-content/60">
        Owned parser and playback fixtures. Browser acceptance only.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {documents.map((document) => (
          <AttachmentChip key={document.id} attachment={document} />
        ))}
        {video ? (
          <AttachmentChip attachment={video} />
        ) : (
          <button
            type="button"
            disabled={recording || support === "unsupported"}
            className="rounded bg-content/10 px-3 py-2 text-sm disabled:opacity-50"
            onClick={() => {
              const mime = recorderMime();
              if (!mime) {
                setSupport("unsupported");
                return;
              }
              setRecording(true);
              void recordVideo(mime)
                .then(setVideo, (error: unknown) => {
                  if (error instanceof DOMException && error.name === "NotSupportedError")
                    setSupport("unsupported");
                  else setRecordError(String(error));
                })
                .finally(() => setRecording(false));
            }}
          >
            {recording ? "Recording test video…" : "Create owned test video"}
          </button>
        )}
      </div>
      {recordError ? <p role="alert">{recordError}</p> : null}
    </main>
  );
}

function GeneratedImagesFixture() {
  const params = new URLSearchParams(location.search);
  const shape = params.get("shape");
  const withGeneration = params.has("generation");
  const [data] = useState(() => {
    const canvas = document.createElement("canvas");
    canvas.width = shape === "tall" ? 900 : shape === "small" ? 160 : 1440;
    canvas.height = shape === "tall" ? 2400 : shape === "small" ? 100 : 900;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "48px sans-serif";
    context.fillText("Left edge", 20, 80);
    context.fillText("Right edge", canvas.width - 280, 80);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  return (
    <main
      style={{
        inlineSize: "100%",
        maxInlineSize: 600,
        minInlineSize: 0,
        marginInline: "auto",
        background: "var(--ui-surface)",
      }}
    >
      <GeneratedImage
        image={{
          data,
          name: "wide.png",
          path: "/fixture/wide.png",
          mimeType: "image/png",
          size: 0,
        }}
        generation={withGeneration ? { itemId: "fixture-gen", status: "completed" } : undefined}
      />
    </main>
  );
}

function ChatOverflowFixture() {
  const [opened, setOpened] = useState("");
  const path = `/workspace/${"long-directory-name/".repeat(18)}changes.ts`;
  return (
    <main className="mx-auto w-full max-w-2xl min-w-0 p-4">
      <section aria-label="File change" className="flex min-w-0 items-center gap-2">
        <span>Edit</span>
        <ToolDiffPreview
          preview={{ kind: "write", path, lines: [{ kind: "add", text: "added" }] }}
          label={path}
          status="accepted"
          onOpen={() => setOpened(path)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
        >
          <span className="shrink-0">TS</span>
          <span data-file-label className="min-w-0 truncate">
            {path}
          </span>
        </ToolDiffPreview>
      </section>
      <section aria-label="User text">
        <UserTextPreview
          markdown
          parts={[{ kind: "text", text: "unbroken".repeat(200), compact: true }]}
          messageId="overflow-user"
          renderActions={() => null}
        />
      </section>
      <AgentMarkdown
        text={[
          "```ts",
          ...Array.from(
            { length: 16 },
            (_, i) => `const value${i} = '${"long-value".repeat(20)}';`,
          ),
          "```",
          "",
          "| Name | Value |",
          "| --- | --- |",
          `| ${"long-cell".repeat(80)} | result |`,
          "",
          "Message after wide content.",
        ].join("\n")}
      />
      <output aria-label="Opened file">{opened ? "opened" : ""}</output>
    </main>
  );
}

function LocalImageFixture() {
  const contextual = new URLSearchParams(location.search).has("contextual-path");
  const cwd = contextual ? "G:/Projects/app" : "/fixture";
  const path = contextual
    ? "C:/Users/owner/Pictures/Chat captures/Ekran görüntüsü.png"
    : "/fixture/chat-preview.png";
  const [opened, setOpened] = useState("");
  const [ready] = useState(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1440;
    canvas.height = 900;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = "48px sans-serif";
    context.fillText("LEFT EDGE", 20, 80);
    context.fillText("RIGHT EDGE", 1100, 80);
    context.fillText("BOTTOM EDGE", 560, 860);
    const source = canvas.toDataURL("image/png");
    // Local images load through an exact native file grant and the asset protocol, not as bytes.
    mockIPC((command, args) => {
      if (command === "stat_files") {
        return (args as { paths: string[] }).paths.map((candidate) => ({
          path: candidate,
          mtimeMs: candidate === path ? 1 : null,
          isDir: false,
        }));
      }
      if (command === "prepare_local_file" && (args as { path: string }).path === path) {
        return path;
      }
      throw new Error(`Unsupported fixture command: ${command}`);
    });
    (
      window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: () => string } }
    ).__TAURI_INTERNALS__.convertFileSrc = () => source;
    return true;
  });
  return ready ? (
    <main
      style={{
        inlineSize: "100%",
        maxInlineSize: 864,
        marginInline: "auto",
        padding: 16,
        boxSizing: "border-box",
      }}
    >
      <AgentMarkdown
        text={
          contextual
            ? "Files in `C:\\Users\\owner\\Pictures\\Chat captures`\n\n1. `Ekran görüntüsü.png`\n2. `missing.png`"
            : "![Chat preview](/fixture/chat-preview.png)\n\nThe complete message after the image."
        }
        cwd={cwd}
        localMedia
        onOpenFile={setOpened}
      />
      <output aria-label="Opened image">{opened}</output>
    </main>
  ) : null;
}

function AttachmentActionsFixture() {
  const [file] = useState(() =>
    attachment(
      "15-terminus-inventory-and-configuration-notes.txt",
      "text/plain",
      new TextEncoder().encode("Attachment contents\n" + "long-content-".repeat(60)),
    ),
  );
  const [draft, setDraft] = useState("");
  const [removed, setRemoved] = useState(false);
  return (
    <main className="min-h-dvh bg-background-base p-3 text-content">
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {!removed && (
          <AttachmentChip
            attachment={file}
            token="[file1]"
            onInsertToken={() => setDraft((value) => value + "[file1]")}
            onRemove={() => setRemoved(true)}
          />
        )}
      </div>
      <output aria-label="Draft">{draft}</output>
    </main>
  );
}

function AttachmentSurfacesFixture() {
  return (
    <main className="flex gap-3 p-4">
      {[
        attachment("report.txt", "text/plain", new Uint8Array([1])),
        attachment(
          "sheet.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          new Uint8Array([1]),
        ),
        attachment("clip.mp4", "video/mp4", new Uint8Array([1])),
        attachment("contract.pdf", "application/pdf", new Uint8Array([1])),
      ].map((file) => (
        <AttachmentChip key={file.id} attachment={file} />
      ))}
    </main>
  );
}

function BrowserAnnotationFixture() {
  const item: Attachment = {
    ...attachment("selection.txt", "text/plain", new Uint8Array([1])),
    browserAnnotation: {
      id: "selection",
      projectId: "fixture",
      sessionId: "fixture",
      navigationId: "fixture",
      capturedAt: "2026-10-12T00:00:00Z",
      pageUrl: "https://example.test/",
      viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
      devicePixelRatio: 1,
      trust: "untrusted-page-data",
      limitations: [],
      comment: "Review spacing",
      element: {
        tag: "button",
        text: "Continue",
        selector: "body > button",
        path: "body > button",
        bounds: { x: 10, y: 20, width: 50, height: 30 },
        center: { x: 35, y: 35 },
        ancestry: [],
        computedStyle: {},
      },
    },
  };
  return (
    <main className="p-4">
      <AttachmentChip attachment={item} />
    </main>
  );
}

function StalePullRequestFixture() {
  const [client] = useState(() => {
    const queryClient = new QueryClient();
    const snapshot = fixturePullRequestDetail({
      repo: "acme/widgets",
      number: 73,
      title: "Fixture review",
      headSha: "a".repeat(40),
      checks: [{ name: "build", status: "success" }],
    });
    queryClient.setQueryData(pullRequestKeys.part("/fixture", "snapshot", snapshot.ref), {
      ...snapshot,
      stale: true,
    });
    return queryClient;
  });
  return (
    <QueryClientProvider client={client}>
      <WorkItemAvatarFixture />
    </QueryClientProvider>
  );
}

function WorkItemAvatarFixture() {
  const avatar =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Crect width='24' height='24' fill='%23aa5577'/%3E%3C/svg%3E";
  mockIPC((command) => {
    if (command === "git_github_work_item")
      return {
        kind: "pr",
        number: 73,
        title: "Fixture review",
        url: "https://github.com/acme/widgets/pull/73",
        state: "open",
        repo: "acme/widgets",
        assignees: [{ login: "grace", avatarUrl: avatar }],
        labels: [],
        draft: false,
      };
    if (command === "git_github_work_item_details")
      return {
        body: "Review fixture",
        author: "ada",
        authorAvatarUrl: avatar,
        baseRefName: "main",
        headRefName: "feature",
        reviewDecision: "",
      };
    if (command.startsWith("plugin:event|")) return 1;
    throw new Error(`Unsupported fixture command: ${command}`);
  });
  return (
    <main className="p-4">
      <p data-inline-attachment>
        <AttachmentTokenText
          text="Read [file1]"
          attachments={[
            {
              id: "fixture-file",
              name: "notes.md",
              kind: "file",
              mimeType: "text/markdown",
              size: 128,
              path: "/fixture/notes.md",
            },
          ]}
        />
      </p>
      <UserLinkPreview
        cwd="/fixture"
        // Parsed like a pasted link, so the fixture follows the link model's work item shape.
        link={parseStandaloneHttpUrl("https://github.com/acme/widgets/pull/73")!}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  new URLSearchParams(location.search).has("annotation-chip") ? (
    <BrowserAnnotationFixture />
  ) : new URLSearchParams(location.search).has("stale-pull-request") ? (
    <StalePullRequestFixture />
  ) : new URLSearchParams(location.search).has("work-item-avatar") ? (
    <WorkItemAvatarFixture />
  ) : new URLSearchParams(location.search).has("attachment-surfaces") ? (
    <AttachmentSurfacesFixture />
  ) : new URLSearchParams(location.search).has("attachment-actions") ? (
    <AttachmentActionsFixture />
  ) : new URLSearchParams(location.search).has("chat-overflow") ? (
    <ChatOverflowFixture />
  ) : new URLSearchParams(location.search).has("local-image") ? (
    <LocalImageFixture />
  ) : new URLSearchParams(location.search).has("generated-images") ? (
    <GeneratedImagesFixture />
  ) : (
    <Fixture />
  ),
);
