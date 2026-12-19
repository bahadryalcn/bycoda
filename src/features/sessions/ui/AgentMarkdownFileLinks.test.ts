// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";

const copy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: copy }));
const macReport = "/Users/kraba/projects/app/report.md";
const macReportUnverified = "/Users/kraba/Downloads/report.md";
const macReportOffline = "/Users/kraba/offline/report.md";
vi.mock("../../files/public/crossMachinePath", () => ({
  isForeignOsLocalPath: (path: string) => path.startsWith("/Users/kraba/"),
  resolveCrossMachinePath: async (path: string) =>
    path === macReport || path === macReportUnverified ? `remote://mac-env${path}` : path,
}));
const existingPaths = new Set([
  `remote://mac-env${macReport}`,
  "G:/My Projects/ayşe/özet.md",
  "G:/My Projects/ayşe",
  "/repo/My Project/özet.md",
  "/repo/src",
  "/Users/me/projects/shop/.artifacts/reports/assessment-pdf/prs-tr.pdf",
  "/Users/me/projects/shop/.artifacts/reports/assessment-pdf/ancestry-tr.pdf",
  "G:/Projects/app/output/previews/pacing-character.html",
  "remote://mac/Users/me/My Project/özet.htm",
  "G:/My Project/Türkçe/özet.md",
  "G:/Isler/Güncel/A25-Y3 Ek Bilirkişi Raporuna İtiraz v5 07.12.26.udf",
  "G:/Isler/Güncel/imza.p7s",
  ...["html", "pdf", "docx", "udf"].map(
    (extension) =>
      `G:/Projects/Acme/UI DEVELOPMENTS/ui-tests/investor-deck/Acme-Observer-Yatirimci-Sunumu.${extension}`,
  ),
]);
vi.mock("../../../platform/tauri/fs", async (importOriginal) => {
  const statFiles = async (paths: string[]) =>
    paths.map((path) => ({
      path,
      mtimeMs: existingPaths.has(path) ? 1 : null,
      isDir: path === "/repo/src" || path === "G:/My Projects/ayşe",
      unverified: path === `remote://mac-env${macReportUnverified}` || undefined,
    }));
  return {
    ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
    statFiles,
    statFilesSettled: statFiles,
  };
});

describe("markdown file navigation", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onOpenFile = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    onOpenFile.mockClear();
    copy.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(text: string, cwd = "/repo") {
    await act(async () =>
      root.render(
        createElement(AgentMarkdown, {
          text,
          cwd,
          onOpenFile,
        }),
      ),
    );
  }

  it.each(["/clear", "/help"])("keeps slash command %s as ordinary code", async (command) => {
    await render(`\`${command}\``);
    expect(container.querySelector('code[role="link"]')).toBeNull();
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("opens each file argument in an inline test command separately", async () => {
    const paths = [
      "src/features/workspace/session-composer-note.test.ts",
      "src/features/workspace/session-composer-question.test.ts",
      "src/features/workspace/composer-model-chip.test.ts",
      "src/features/workspace/new-chat-screen.test.ts",
      "src/ui/composer-editor.test.ts",
      "src/ui/chat-composer.test.ts",
    ];
    const command = `pnpm test -- ${paths.join(" ")}`;
    await render(`- \`${command}\``);
    const links = Array.from(container.querySelectorAll<HTMLElement>('code[role="link"]'));
    expect(links.map((link) => link.textContent)).toEqual(paths);
    expect(container.textContent?.trim()).toBe(command);
    for (const [index, path] of paths.entries()) {
      await act(async () => links[index].click());
      expect(onOpenFile).toHaveBeenNthCalledWith(index + 1, `/repo/${path}`, undefined);
    }
  });

  it("preserves quoted paths and source locations in a command", async () => {
    const command = 'diff "G:/My Projects/ayşe/özet.md:12:3" ./other.md:4';
    await render(`\`${command}\``);
    const links = Array.from(container.querySelectorAll<HTMLElement>('code[role="link"]'));
    expect(links.map((link) => link.textContent)).toEqual([
      "G:/My Projects/ayşe/özet.md· L12:3",
      "./other.md· L4",
    ]);
    expect(container.textContent).toBe('diff "G:/My Projects/ayşe/özet.md· L12:3" ./other.md· L4');
    await act(async () => links[0].click());
    await act(async () => links[1].click());
    expect(onOpenFile).toHaveBeenNthCalledWith(1, "G:/My Projects/ayşe/özet.md", {
      line: 12,
      column: 3,
    });
    expect(onOpenFile).toHaveBeenNthCalledWith(2, "/repo/other.md", { line: 4 });
  });

  it("preserves explicit editor links without revealing absent files", async () => {
    await render("[Missing](/repo/missing-verification-file.ts)");
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith("/repo/missing-verification-file.ts", undefined);
  });

  it.each([macReport, macReportUnverified])(
    "opens a Mac report from a Windows session via links and inline code: %s",
    async (path) => {
      vi.stubGlobal("IntersectionObserver", undefined);
      await render(`[Report](${path}) and \`${path}\``, "G:/Projects/app");

      const links = container.querySelectorAll<HTMLElement>('a, code[role="link"]');
      expect(links).toHaveLength(2);
      expect(container.querySelector("[data-file-reference-missing]")).toBeNull();
      for (const [index, link] of Array.from(links).entries()) {
        await act(async () => link.click());
        expect(onOpenFile).toHaveBeenNthCalledWith(index + 1, `remote://mac-env${path}`, undefined);
      }
    },
  );

  it("keeps an unresolved Mac path clickable without marking it missing", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    await render(`[Report](${macReportOffline}) and \`${macReportOffline}\``, "G:/Projects/app");

    const links = container.querySelectorAll<HTMLElement>('a, code[role="link"]');
    expect(links).toHaveLength(2);
    expect(container.querySelector("[data-file-reference-missing]")).toBeNull();
    for (const [index, link] of Array.from(links).entries()) {
      await act(async () => link.click());
      expect(onOpenFile).toHaveBeenNthCalledWith(index + 1, macReportOffline, undefined);
    }
  });

  it.each(["html", "pdf", "docx"])(
    "opens a generated %s under the folder named in the reply",
    async (extension) => {
      const cwd = "G:/Projects/Acme/UI DEVELOPMENTS/ui-tests";
      const name = `Acme-Observer-Yatirimci-Sunumu.${extension}`;
      await render(
        `Sunumu hazırladım; hepsi \`ui-tests/investor-deck/\` klasöründe:\n\n- \`${name}\``,
        cwd,
      );
      const link = Array.from(container.querySelectorAll<HTMLElement>('code[role="link"]')).find(
        (node) => node.textContent === name,
      );
      expect(link).toBeDefined();
      await act(async () => link!.click());
      expect(onOpenFile).toHaveBeenCalledWith(`${cwd}/investor-deck/${name}`, undefined);
    },
  );

  it.each(["html", "pdf", "docx"])(
    "opens an explicit generated %s link under the folder named in the reply",
    async (extension) => {
      const cwd = "G:/Projects/Acme/UI DEVELOPMENTS/ui-tests";
      const name = `Acme-Observer-Yatirimci-Sunumu.${extension}`;
      await render(`Hepsi \`ui-tests/investor-deck/\` klasöründe:\n\n[${name}](${name})`, cwd);
      await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
      expect(onOpenFile).toHaveBeenCalledWith(`${cwd}/investor-deck/${name}`, undefined);
    },
  );

  it("renders table email addresses as plain code without file icons or row actions", async () => {
    const emails = [
      "admin-e2e@itms.local",
      "pm-e2e@itms.local",
      "assignee-e2e@itms.local",
      "e2e@itms.local",
    ];
    await render(
      "| User | Email |\n| --- | --- |\n" +
        emails.map((email, i) => `| ${i} | \`${email}\` |`).join("\n"),
    );
    expect(container.querySelector('code[role="link"]')).toBeNull();
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    expect(container.querySelectorAll("code svg")).toHaveLength(0);
    expect(container.querySelector('[aria-label="Copy"]')).toBeNull();
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("keeps an explicit file path containing an email clickable", async () => {
    await render("`./exports/user@example.com.json`");
    const link = container.querySelector<HTMLElement>('code[role="link"]')!;
    expect(link).not.toBeNull();
    expect(container.querySelector('[aria-label="Copy"]')).toBeNull();
    await act(async () => link.click());
    expect(onOpenFile).toHaveBeenCalledWith("/repo/exports/user@example.com.json", undefined);
  });

  it.each([
    ["G:\\My Projects\\ayşe\\özet.md", "G:/My Projects/ayşe/özet.md"],
    ["G:\\My Projects\\ayşe", "G:/My Projects/ayşe"],
    ["/repo/My Project/özet.md", "/repo/My Project/özet.md"],
    ["./src", "/repo/src"],
    ["src/", "/repo/src"],
  ])("makes the file or folder %s clickable", async (reference, path) => {
    await render(`\`${reference}\``);
    const link = container.querySelector<HTMLElement>('code[role="link"]');
    expect(link).not.toBeNull();
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    await act(async () => link!.click());
    expect(onOpenFile).toHaveBeenCalledWith(path, undefined);
  });

  it("links a standalone plain-text path", async () => {
    await render("G:/My Projects/ayşe/özet.md");
    const link = container.querySelector<HTMLAnchorElement>("a");
    expect(link).not.toBeNull();
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    await act(async () => link!.click());
    expect(onOpenFile).toHaveBeenCalledWith("G:/My Projects/ayşe/özet.md", undefined);
  });

  it("renders output citations as named file links", async () => {
    const directory = "/Users/me/projects/shop/.artifacts/reports/assessment-pdf";
    await render(
      `:codex-file-citation{path="${directory}/prs-tr.pdf" purpose="output"}\n\n` +
        `:codex-file-citation{path="${directory}/ancestry-tr.pdf" purpose="output"}`,
    );
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>("a"));
    expect(links.map((link) => link.textContent)).toEqual(["prs-tr.pdf", "ancestry-tr.pdf"]);
    expect(container.textContent).not.toContain("codex-file-citation");
    expect(container.querySelectorAll('[aria-label="Open containing folder"]')).toHaveLength(0);
    for (const [index, name] of ["prs-tr.pdf", "ancestry-tr.pdf"].entries()) {
      await act(async () => links[index].click());
      expect(onOpenFile).toHaveBeenLastCalledWith(`${directory}/${name}`, undefined);
    }
  });

  it.each([
    ["G:/Projects/app/output/previews/pacing-character.html", "G:/Projects/app"],
    ["/Users/me/My Project/özet.htm", "remote://mac/Users/me/My Project"],
  ])("renders visualize HTML %s as a file link", async (path, cwd) => {
    await render(`Önizleme: \uE200visualize\uE202${JSON.stringify({ path })}\uE201 hazır.`, cwd);
    expect(container.textContent).not.toContain("visualize");
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith(
      cwd.startsWith("remote://") ? `remote://mac${path}` : path,
      undefined,
    );
  });

  it.each([
    '\uE200visualize\uE202{"path":"/repo/page.html"}',
    '\uE200visualize\uE202{"path":"https://example.com/page.html"}\uE201',
    '\uE200visualize\uE202{"path":"/repo/page.js"}\uE201',
    "\uE200visualize\uE202{broken}\uE201",
    '`\uE200visualize\uE202{"path":"/repo/page.html"}\uE201`',
    '```text\n\uE200visualize\uE202{"path":"/repo/page.html"}\uE201\n```',
  ])("leaves invalid or example visualize markers literal: %s", async (text) => {
    await render(text);
    expect(container.textContent).toContain("visualize");
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
  });

  it("routes inline citations with spaces and Unicode to their remote host", async () => {
    await render(
      `Rapor: :codex-file-citation{purpose='output' path='/Users/me/My Project/özet.pdf'} hazır.`,
      "remote://mac/Users/me/My Project",
    );
    expect(container.textContent).toContain("Rapor: özet.pdf");
    expect(container.textContent).toContain(" hazır.");
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith("remote://mac/Users/me/My Project/özet.pdf", undefined);
  });

  it.each(["C:\\temp\\reports\\özet.pdf", "G:\\My Projects\\ayşe\\özet.pdf", "./reports/özet.pdf"])(
    "opens citations using the file path %s",
    async (path) => {
      await render(`:codex-file-citation{path="${path}" purpose="output"}`);
      expect(container.textContent).not.toContain("codex-file-citation");
      await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
      expect(onOpenFile).toHaveBeenCalledWith(
        path.startsWith("./") ? `/repo/${path.slice(2)}` : path.replace(/\\/g, "/"),
        undefined,
      );
    },
  );

  it.each([
    ':codex-file-citation{path="/repo/report.pdf"',
    ':codex-file-citation{purpose="output"}',
    ':codex-file-citation{path="https://example.com/report.pdf" purpose="output"}',
    ':codex-file-citation{path="//host/share/report.pdf" purpose="output"}',
    '`:codex-file-citation{path="/repo/report.pdf" purpose="output"}`',
    '```text\n:codex-file-citation{path="/repo/report.pdf" purpose="output"}\n```',
  ])("keeps incomplete, unsafe, and code citations literal: %s", async (text) => {
    await render(text);
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    expect(container.textContent).toContain("codex-file-citation");
  });

  it.each([
    [
      "[Source](/home/dev/repo/src/main.ts:8:2)",
      "remote://env/home/dev/repo",
      "remote://env/home/dev/repo/src/main.ts",
    ],
    [
      "[Source](<G:/My Project/özet.md:8:2>)",
      "remote://env/G:/My Project",
      "remote://env/G:/My Project/özet.md",
    ],
  ])("keeps remote markdown navigation on the owning machine", async (text, cwd, path) => {
    await render(text, cwd);
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith(path, { line: 8, column: 2 });
  });

  it("keeps protocol methods and ordinary identifiers as code, not file chips", async () => {
    await render("`currentTime/read` and `experimentalApi` and `true`");
    for (const code of container.querySelectorAll("code")) {
      expect(code.getAttribute("role")).toBeNull();
      expect(code.querySelector('[aria-hidden="true"]')).toBeNull();
      await act(async () => code.click());
    }
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it.each(["Dockerfile", "Makefile", "Gemfile", "LICENSE", ".gitignore"])(
    "opens the extensionless/dotfile reference %s",
    async (name) => {
      await render(`\`${name}\``);
      const link = container.querySelector<HTMLElement>('code[role="link"]');
      expect(link).not.toBeNull();
      await act(async () => link!.click());
      expect(onOpenFile.mock.calls).toHaveLength(1);
      expect(onOpenFile.mock.calls[0][0]).toBe(`/repo/${name}`);
    },
  );

  it("opens inline file references at their line and column with the keyboard", async () => {
    await render("`src/main.ts:12:3`");
    const link = container.querySelector<HTMLElement>('code[role="link"]')!;
    await act(async () =>
      link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(onOpenFile).toHaveBeenCalledWith("/repo/src/main.ts", {
      line: 12,
      column: 3,
    });
  });

  it.each([
    ["docs/my%20file.md", "/repo/docs/my file.md", undefined],
    ["docs/my%20file.md:12:3", "/repo/docs/my file.md", { line: 12, column: 3 }],
    ["docs/progress%25.md", "/repo/docs/progress%.md", undefined],
  ] as const)("opens the encoded inline file reference %s", async (reference, path, navigation) => {
    await render(`\`${reference}\``);
    const link = container.querySelector<HTMLElement>('code[role="link"]');
    expect(link).not.toBeNull();
    await act(async () => link!.click());
    expect(onOpenFile).toHaveBeenCalledWith(path, navigation);
  });

  it("decodes spaces in markdown file links and preserves the source line", async () => {
    await render("[Guide](<docs/My Guide.md#L7-L9>)");
    expect(container.innerHTML).toContain("<a");
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith("/repo/docs/My Guide.md", {
      line: 7,
    });
  });

  it.each(["`main.ts:12`", "[Source](main.ts:12)"])(
    "opens a bare filename with a line number: %s",
    async (text) => {
      await render(text);
      const link = container.querySelector<HTMLElement>('code[role="link"], a');
      expect(link).not.toBeNull();
      await act(async () => link!.click());
      expect(onOpenFile).toHaveBeenCalledWith("/repo/main.ts", { line: 12 });
    },
  );

  it.each(["/%2Fhost/share/file.md", "%2F%2Fhost/share/file.md:12", "%5C%5Chost/share/file.md"])(
    "does not open an encoded network path as a local file: %s",
    async (href) => {
      await render(`[Source](${href})`);
      for (const link of container.querySelectorAll<HTMLAnchorElement>("a")) {
        await act(async () => link.click());
      }
      expect(onOpenFile).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["./docs/guide.md#installation", "/repo/docs/guide.md"],
    ["./report%23L2.md#installation", "/repo/report#L2.md"],
  ])("opens %s without treating the heading anchor as part of its filename", async (href, path) => {
    await render(`[Guide](${href})`);
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith(path, undefined);
  });

  it("opens absolute file URLs at the referenced line", async () => {
    await render("[Source](file:///Users/me/My%20Project/main.ts#L4)");
    expect(container.innerHTML).toContain("<a");
    await act(async () => container.querySelector<HTMLAnchorElement>("a")!.click());
    expect(onOpenFile).toHaveBeenCalledWith("/Users/me/My Project/main.ts", {
      line: 4,
    });
  });

  it.each([
    "[Source](file://localhost/%2Fhost/share/file.md)",
    "`file://localhost/%2Fhost/share/file.md`",
    "`file://localhost/%5Chost/share/file.md`",
    "`%2F%2Fhost%2Fshare%2Ffile.md`",
    "```12:16:file://localhost/%2Fhost/share/file.md\nexample\n```",
  ])("does not pass a network file URL to the native file opener: %s", async (text) => {
    await render(text);
    expect(container.querySelector('code[role="link"], .markdown-code-path-link')).toBeNull();
    for (const link of container.querySelectorAll<HTMLAnchorElement>("a")) {
      await act(async () => link.click());
    }
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("opens a code citation at the first displayed source line", async () => {
    await render("```12:16:src/main.ts\nexport const answer = 42;\n```");
    const link = container.querySelector<HTMLButtonElement>(".markdown-code-path-link");
    expect(link).not.toBeNull();
    await act(async () => link!.click());
    expect(onOpenFile).toHaveBeenCalledWith("/repo/src/main.ts", { line: 12 });
  });

  it.each([
    "```12:16:G:/My Project/Türkçe/özet.md\nconst answer = 42;\n```",
    "```G:/My Project/Türkçe/özet.md startLine=12\nconst answer = 42;\n```",
  ])("preserves spaces and Unicode in code fence paths: %s", async (text) => {
    await render(text);
    const link = container.querySelector<HTMLButtonElement>(".markdown-code-path-link")!;
    expect(link.textContent).toBe("G:/My Project/Türkçe/özet.md");
    expect(container.querySelector('[aria-label="Open containing folder"]')).toBeNull();
    await act(async () => link.click());
    expect(onOpenFile).toHaveBeenCalledWith("G:/My Project/Türkçe/özet.md", {
      line: 12,
    });
  });

  it("preserves external web links and keeps executable URL schemes blocked", async () => {
    await render(
      [
        "[Documentation](https://example.com/docs)",
        "[Script](javascript:alert%281%29)",
        "[Data](data:text/html,bad)",
        "[Hidden](javascript:../src/main.ts)",
      ].join("\n\n"),
    );
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["https://example.com/docs"]);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("shows the target line number on file links without duplicating explicit label lines", async () => {
    await render(
      "See [LocalMedia.tsx](src/features/sessions/ui/LocalMedia.tsx:31) and [LocalMedia.tsx:42](src/features/sessions/ui/LocalMedia.tsx:42).",
    );
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a.file-ref")];
    expect(links).toHaveLength(2);
    expect(links[0].querySelector(".file-ref-label")?.textContent).toBe("LocalMedia.tsx");
    expect(links[0].querySelector(".file-ref-location")?.textContent).toBe("· L31");
    expect(links[1].querySelector(".file-ref-label")?.textContent).toBe("LocalMedia.tsx");
    expect(links[1].querySelector(".file-ref-location")?.textContent).toBe("· L42");
  });

  it("opens and offers context-menu actions for inline .udf filenames with spaces and Unicode", async () => {
    await render(
      "Dosyalar (`G:/Isler/Güncel/`):\n- `A25-Y3 Ek Bilirkişi Raporuna İtiraz v5 07.12.26.udf`",
      "G:/Isler",
    );
    const links = [...container.querySelectorAll<HTMLElement>('code[role="link"]')];
    const udfLink = links.find((el) => el.textContent?.includes(".udf"));
    expect(udfLink).toBeDefined();
    await act(async () => udfLink!.click());
    expect(onOpenFile).toHaveBeenCalledWith(
      "G:/Isler/Güncel/A25-Y3 Ek Bilirkişi Raporuna İtiraz v5 07.12.26.udf",
      undefined,
    );
    expect(copy).not.toHaveBeenCalled();

    await act(async () => {
      udfLink!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
    });
    const menu = document.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("Copy path");
  });

  it("promotes unlisted-extension bare filenames confirmed in message context while keeping unknown identifiers as code", async () => {
    await render(
      "Klasör `G:/Isler/Güncel/`: `imza.p7s` hazır, `images.generate` kod olarak kalır.",
      "G:/Isler",
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const links = [...container.querySelectorAll<HTMLElement>('code[role="link"]')];
    const p7sLink = links.find((el) => el.textContent?.includes("imza.p7s"));
    expect(p7sLink).toBeDefined();
    expect(links.some((el) => el.textContent?.includes("images.generate"))).toBe(false);
    await act(async () => p7sLink!.click());
    expect(onOpenFile).toHaveBeenCalledWith("G:/Isler/Güncel/imza.p7s", undefined);
  });

  it("inserts break opportunities after path separators while preserving link text", async () => {
    const longPath =
      "packages/workbench/src/features/conversations/transcript/components/TranscriptSearchResultHighlight.tsx";
    await render(`\`${longPath}\``);
    const label = container.querySelector<HTMLElement>(".file-ref-label");
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe(longPath);
    expect(label?.querySelectorAll("wbr")).toHaveLength(7);
  });

  it("shows a visible missing icon and label only when a file is confirmed missing", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    await act(async () =>
      root.render(
        createElement(AgentMarkdown, {
          text: "[Existing](/repo/My Project/özet.md) and [Gone](/repo/confirmed-missing-file.pdf)",
          cwd: "/repo",
          localMedia: true,
          onOpenFile,
        }),
      ),
    );
    await vi.waitFor(() => {
      expect(container.querySelectorAll("[data-file-reference-missing]")).toHaveLength(1);
    });
    const missingWrapper = container.querySelector<HTMLElement>("[data-file-reference-missing]")!;
    expect(missingWrapper.querySelector("a")?.textContent).toBe("Gone");
    const status = missingWrapper.querySelector<HTMLElement>(".file-ref-missing-status");
    expect(status).not.toBeNull();
    expect(status?.textContent).toBe("Missing");
    expect(status?.querySelector("svg")).not.toBeNull();
  });

  it("opens colon line-range links, inline code, prose references and spaced file links", async () => {
    await render(
      "Updated [main.ts](src/main.ts:10-25), `src/other.ts:14-20`, [Guide](docs/My Guide.md#L7-9), and see host/engine.ts:42-50 or app.ts:8.",
    );
    const links = Array.from(container.querySelectorAll<HTMLElement>('a, code[role="link"]'));
    expect(links).toHaveLength(5);
    for (const link of links) await act(async () => link.click());
    expect(onOpenFile).toHaveBeenNthCalledWith(1, "/repo/src/main.ts", { line: 10 });
    expect(onOpenFile).toHaveBeenNthCalledWith(2, "/repo/src/other.ts", { line: 14 });
    expect(onOpenFile).toHaveBeenNthCalledWith(3, "/repo/docs/My Guide.md", { line: 7 });
    expect(onOpenFile).toHaveBeenNthCalledWith(4, "/repo/host/engine.ts", { line: 42 });
    expect(onOpenFile).toHaveBeenNthCalledWith(5, "/repo/app.ts", { line: 8 });
  });

  it("opens Windows Git Bash MSYS2 paths on both local and remote Windows sessions", async () => {
    for (const [cwd, expected] of [
      ["G:/Projects/app", "G:/Projects/app/src/main.ts"],
      ["remote://win/G:/Projects/app", "remote://win/G:/Projects/app/src/main.ts"],
    ] as const) {
      onOpenFile.mockClear();
      await render(
        "Check `/g/Projects/app/src/main.ts:12-18` and [main](/g/Projects/app/src/main.ts:24).",
        cwd,
      );
      const links = Array.from(container.querySelectorAll<HTMLElement>('code[role="link"], a'));
      expect(links).toHaveLength(2);
      await act(async () => links[0].click());
      await act(async () => links[1].click());
      expect(onOpenFile).toHaveBeenNthCalledWith(1, expected, { line: 12 });
      expect(onOpenFile).toHaveBeenNthCalledWith(2, expected, { line: 24 });
    }
  });
});
