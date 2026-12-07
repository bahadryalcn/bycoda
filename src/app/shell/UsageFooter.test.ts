import { withQueryClient } from "../../../tests/browser/support/queryTest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UsageFooter as QueryComponent } from "./UsageFooter";
import { idleRateLimits } from "../../features/providers/model/rateLimits";
import { setCachedRateLimits } from "../../features/providers/model/rateLimitsCache";

vi.mock("../../features/settings/public/useKeybindingShortcut", () => ({
  useKeybindingShortcut: (command: string) => (command === "Terminal: New" ? "Alt+Shift+T" : null),
}));

describe("UsageFooter terminal control", () => {
  it("keeps the overflowing provider strip on one line with a hidden scrollbar", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, { providers: [], onNewTerminal: vi.fn() }),
    );
    expect(markup).toContain("data-provider-usage");
    // The strip stays one line; clipped chips remain reachable by scrolling and keyboard focus.
    expect(markup).toContain('data-scrollbar="hidden"');
  });

  it("replaces the generic terminal button with the live process control", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        terminals: [
          {
            id: "terminal-1",
            process: "npm",
            cwd: "/repo",
            label: "repo",
          },
        ],
        terminalOpen: true,
        onToggleTerminal: vi.fn(),
        onNewTerminal: vi.fn(),
        onShowTerminal: vi.fn(),
        projectTerminalActive: true,
      }),
    );

    // The running process is named by the accessible label; the control is an icon.
    expect(markup).toContain('aria-label="Hide terminal npm"');
    expect(markup).not.toContain('aria-label="New Terminal');
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  it("keeps the generic terminal button when no process is running", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        onNewTerminal: vi.fn(),
      }),
    );

    expect(markup).toContain('aria-label="New Terminal');
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  it("places conversation tools to the left of the terminal button", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        onNewTerminal: vi.fn(),
        tools: { cwd: "/repo", sessionId: "session-1", title: "Chat" },
      }),
    );

    const tools = markup.indexOf('aria-label="Conversation tools"');
    expect(tools).toBeGreaterThan(-1);
    expect(tools).toBeLessThan(markup.indexOf('aria-label="New Terminal'));
  });

  it("keeps an unavailable terminal visible and explains why", () => {
    const reason = "Open this project on its machine to use the terminal.";
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, { providers: [], terminalUnavailableReason: reason }),
    );
    expect(markup.match(/<button/g)).toHaveLength(1);
    // `disabledReason` keeps the control focusable (aria-disabled) so keyboard users reach the reason.
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain(`aria-description="${reason}"`);
    // The reason rides in the shared tooltip on hover, never a native title bubble.
    expect(markup).not.toContain("title=");
    expect(markup).toContain('aria-label="Terminal"');
  });

  it("does not highlight a saved terminal while its panel is hidden", () => {
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, {
        providers: [],
        onShowTerminal: vi.fn(),
        projectTerminalActive: true,
        projectTerminalVisible: false,
      }),
    );
    expect(markup).toContain('aria-pressed="false"');
    expect(markup).not.toContain("bg-selection");
  });
});

describe("UsageFooter provider strip", () => {
  const seed = (provider: "claude" | "codex", weekly: number) =>
    setCachedRateLimits(provider, "default", {
      ...idleRateLimits(provider),
      status: "ok",
      updatedAt: 1,
      session: { usedPercent: 10, windowMinutes: 300, resetsAt: null },
      weekly: { usedPercent: weekly, windowMinutes: 10080, resetsAt: null },
    });

  it("stands for every provider with the fullest one where a single control fits", () => {
    seed("claude", 84);
    seed("codex", 93);
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, { providers: ["claude", "codex"], single: true }),
    );
    // One button, for the provider at its limit, carrying the limit mark.
    expect(markup.match(/<button/g)).toHaveLength(1);
    expect(markup).toContain('data-usage-attention="danger"');
    expect(markup).not.toContain('data-usage-attention="warning"');
  });

  it("keeps the fullest provider on screen when the strip is too narrow for all", () => {
    seed("claude", 84);
    seed("codex", 93);
    const markup = renderToStaticMarkup(
      createElement(UsageFooter, { providers: ["claude", "codex"] }),
    );
    expect(markup.match(/usage details/g)).toHaveLength(2);
    // Only the other provider's wrapper may hide; the limit one never does.
    const hiding = markup.match(/<span class="contents[^"]*"/g) ?? [];
    expect(hiding).toHaveLength(2);
    expect(hiding.filter((wrapper) => wrapper.includes("/usage:hidden"))).toHaveLength(1);
    expect(markup.indexOf("/usage:hidden")).toBeLessThan(
      markup.indexOf('data-usage-attention="warning"'),
    );
    expect(markup.indexOf('<span class="contents"')).toBeLessThan(
      markup.indexOf('data-usage-attention="danger"'),
    );
  });
});

const UsageFooter = withQueryClient(QueryComponent);
