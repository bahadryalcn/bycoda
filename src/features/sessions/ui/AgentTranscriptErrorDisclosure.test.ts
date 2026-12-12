// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Reduced motion: a closing row unmounts its body at once instead of waiting for the collapse.
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("tool error disclosure", () => {
  it("keeps a failed command collapsed until clicked and lets the reader close it again", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Start the app" },
      {
        id: "command",
        role: "tool",
        text: "Run npm run dev",
        tool: {
          kind: "shell",
          status: "failed",
          detail:
            "\u001b[?9001h\u001b]0;pwsh.exe\u0007\r\nError: listen EPERM\n    at Server.setupListenHandle",
        },
      },
    ];

    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));

    const trigger = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show error details for"]',
    )!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-tool-inspection]")).toBeNull();
    expect(container.textContent).toContain("Error: listen EPERM");
    expect(container.textContent).not.toContain("Server.setupListenHandle");

    act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Server.setupListenHandle");
    expect(container.textContent).not.toContain("pwsh.exe");
    expect(container.textContent).not.toContain("");

    act(() => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("Server.setupListenHandle");
    act(() => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps failed shell and MCP rows collapsed when their running group opens", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Run checks" },
      {
        id: "shell",
        role: "tool",
        text: "npm test",
        tool: { kind: "shell", status: "failed", detail: "Shell failure\nshell-output-marker" },
      },
      {
        id: "mcp",
        role: "tool",
        text: "MCP Tool conversation_tools_call",
        tool: { kind: "mcp", status: "failed", detail: "Tool failure\nmcp-output-marker" },
      },
      {
        id: "running",
        role: "tool",
        text: "pnpm lint",
        tool: { kind: "shell", status: "in_progress" },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    const group = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show the steps for"]',
    )!;
    act(() => group.click());
    expect(container.querySelector("[data-tool-inspection]")).toBeNull();

    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('summary[aria-label^="Show error details for"]'),
    );
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      expect(row.getAttribute("aria-expanded")).toBe("false");
      expect(row.querySelector("svg.text-\\(--ui-tone-danger-fg\\)")).not.toBeNull();
      act(() => row.click());
      expect(row.getAttribute("aria-expanded")).toBe("true");
      expect(container.querySelector("[data-tool-inspection]")?.textContent).toContain(
        index === 0 ? "shell-output-marker" : "mcp-output-marker",
      );
      act(() => row.click());
      expect(container.querySelector("[data-tool-inspection]")).toBeNull();
    }
  });
});

describe("Bycoda CLI disclosure", () => {
  it("keeps a successful result compact and makes it inspectable on click", () => {
    const command = "/repo/target/debug/Bycoda.app/Contents/MacOS/bycoda app notes.list";
    const blocks: Block[] = [
      { id: "user", role: "user", text: "/bycoda list notes" },
      {
        id: "notes",
        role: "tool",
        text: command,
        tool: {
          kind: "shell",
          status: "completed",
          detail: '{"ok":true,"result":{"notes":[{"title":"Ideas"}]}}',
        },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));

    const row = container.querySelector<HTMLElement>('[data-bycoda-tool-call="notes.list"]');
    const trigger = row?.querySelector<HTMLElement>(
      'summary[aria-label="Show output for bycoda: List notes"]',
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(row?.querySelector("pre")).toBeNull();
    expect(row?.textContent).toContain("Ranbycoda app notes.list");
    expect(
      row?.querySelector(
        'img[src="/brand/bycoda/mark-black.svg"], img[src="/brand/bycoda/mark-white.svg"]',
      ),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("Contents/MacOS/bycoda");
    expect(container.textContent).not.toContain('"title":"Ideas"');
    act(() => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    // A small payload has no expand-all control; open its collapsed branches row by row.
    for (let pass = 0; pass < 4; pass += 1) {
      const next = row?.querySelector<HTMLElement>('[role="treeitem"][aria-expanded="false"]');
      if (!next) break;
      act(() => next.click());
    }
    expect(row?.textContent).toContain("Ideas");
  });

  it("shows a failed call's error and opens its output when clicked", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "/bycoda list notes" },
      {
        id: "notes",
        role: "tool",
        text: "bycoda app notes.list",
        tool: { kind: "shell", status: "failed", detail: "Connection refused" },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));

    const trigger = container.querySelector<HTMLElement>(
      'summary[aria-label="Show error details for bycoda: List notes"]',
    );
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    const count = () => (container.textContent ?? "").split("Connection refused").length - 1;
    expect(count()).toBe(1);

    act(() => trigger?.click());
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(count()).toBe(2);
  });
});

describe("tool output inspection", () => {
  it("shows a later failure first while preserving earlier useful output", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Run checks" },
      {
        id: "tool",
        role: "tool",
        text: "Run pnpm test",
        tool: {
          kind: "shell",
          status: "failed",
          output: "Compilation succeeded",
          detail: "Tests failed: assertion mismatch",
        },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    const trigger = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show error details for"]',
    )!;
    act(() => trigger.click());
    const sections = Array.from(container.querySelectorAll("[data-tool-inspection] section"));
    expect(sections[0].querySelector("h4")?.textContent).toBe("Error");
    expect(sections[0].textContent).toContain("Tests failed: assertion mismatch");
    expect(sections[1].querySelector("h4")?.textContent).toBe("Output");
    expect(sections[1].textContent).toContain("Compilation succeeded");
  });

  it("reveals a successful top-level command result only when requested", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Inspect the app" },
      {
        id: "tool",
        role: "tool",
        text: "Run pnpm build",
        tool: {
          kind: "shell",
          status: "completed",
          detail: "Build succeeded: output-marker",
        },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    expect(container.querySelector("[data-tool-inspection]")).toBeNull();
    const trigger = container.querySelector<HTMLElement>('summary[aria-label^="Show output for"]');
    expect(trigger).not.toBeNull();
    act(() => trigger?.click());
    expect(container.querySelector("[data-tool-inspection]")?.textContent).toContain(
      "output-marker",
    );
    expect(container.querySelector("[data-tool-inspection] pre")?.getAttribute("data-face")).toBe(
      "mono",
    );
    act(() => trigger?.click());
    expect(container.querySelector("[data-tool-inspection]")).toBeNull();
  });

  it("opens retained code beyond the small preview without reading the current file", () => {
    const onOpenFile = vi.fn();
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Write the app" },
      {
        id: "tool",
        role: "tool",
        text: "Write src/App.tsx",
        tool: {
          kind: "write",
          status: "completed",
          preview: {
            kind: "write",
            path: "src/App.tsx",
            contentOnly: true,
            lines: [{ kind: "context", text: "short preview" }],
            inspection: {
              kind: "content",
              text: "full code\nlast-line-marker",
              truncated: true,
            },
          },
        },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true, onOpenFile })));
    expect(container.textContent).not.toContain("last-line-marker");
    const trigger = container.querySelector<HTMLElement>('summary[aria-label^="Show changes for"]');
    act(() => trigger?.click());
    expect(container.querySelector("[data-tool-inspection]")?.textContent).toContain(
      "last-line-marker",
    );
    expect(container.textContent).toContain("Content shortened");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("lets the reader inspect running and empty-output commands in the main chat", () => {
    const command =
      "~/Library/Android/sdk/platform-tools/adb -s 721fb4c9 reverse tcp:8081 tcp:8081; cd /Users/dev/app";
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Start metro" },
      {
        id: "running-cmd",
        role: "tool",
        text: command,
        tool: {
          kind: "execute",
          title: command,
          status: "in_progress",
        },
      },
      {
        id: "empty-cmd",
        role: "tool",
        text: "git add -A",
        tool: {
          kind: "execute",
          title: "git add -A",
          status: "completed",
          preview: {
            kind: "shell",
            title: "git add -A",
            inspection: { kind: "command", text: "git add -A\ngit status --short" },
          },
        },
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
    // Open the phase first since there are two commands in the group.
    const phaseTrigger = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show the steps for"]',
    );
    expect(phaseTrigger).not.toBeNull();
    act(() => phaseTrigger?.click());

    const triggers = Array.from(
      container.querySelectorAll<HTMLElement>('summary[aria-label^="Show output for"]'),
    );
    expect(triggers).toHaveLength(2);

    act(() => triggers[0]!.click());
    expect(container.querySelector("[data-tool-inspection] pre")?.textContent).toBe(command);

    act(() => triggers[1]!.click());
    const panels = Array.from(container.querySelectorAll("[data-tool-inspection] pre")).map(
      (node) => node.textContent,
    );
    expect(panels).toContain("git add -A\ngit status --short");
  });

  it("strips leading-slash Windows drive paths and aligns collapsed failed tool errors inside a phase", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Check spec" },
      {
        id: "read-ok",
        role: "tool",
        text: "Read /G:/Projects/my_projects/monocode/README.md",
        tool: {
          kind: "read",
          status: "completed",
          preview: { kind: "read", path: "/G:/Projects/my_projects/monocode/README.md" },
        },
      },
      {
        id: "read-fail",
        role: "tool",
        text: "Read /G:/Projects/my_projects/monocode/SPEC.md",
        tool: {
          kind: "read",
          status: "failed",
          detail: "file does not exist",
          preview: { kind: "read", path: "/G:/Projects/my_projects/monocode/SPEC.md" },
        },
      },
    ];
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks,
          cwd: "G:\\Projects\\my_projects\\monocode",
          busy: true,
        }),
      ),
    );
    const group = container.querySelector<HTMLElement>(
      'summary[aria-label^="Show the steps for"]',
    )!;
    act(() => group.click());

    const failedSummary = container.querySelector<HTMLElement>(
      'summary[aria-label="Show error details for Read SPEC.md"]',
    );
    expect(failedSummary).not.toBeNull();
    expect(container.textContent).not.toContain("/G:/Projects/my_projects/monocode");

    const errorLine = failedSummary?.closest(".transcript-tool-row")?.querySelector("p");
    expect(errorLine?.textContent).toBe("file does not exist");
    expect(errorLine?.className).toContain("px-2");
    expect(errorLine?.className).toContain("pb-1.5");
  });
});
