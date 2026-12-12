import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ComposerAction } from "./Composer";

function renderAction(busy: boolean, hasValue: boolean, allowBusySubmit = true) {
  return renderToStaticMarkup(
    createElement(ComposerAction, {
      busy,
      hasValue,
      allowBusySubmit,
      onSend: vi.fn(),
      onStop: vi.fn(),
    }),
  );
}

describe("ComposerAction", () => {
  it("keeps Stop alongside Send when typing during a running turn", () => {
    const empty = renderAction(true, false);
    expect(empty).toContain('aria-label="Stop"');
    expect(empty).not.toContain('aria-label="Send"');

    const typed = renderAction(true, true);
    expect(typed).toContain('aria-label="Send"');
    expect(typed).toContain('data-button-variant="primary"');
    expect(typed).toContain('aria-label="Stop"');
    // Send/Stop hints (with their key caps) ride in the shared tooltip, never a native title.
    expect(typed).not.toContain(" title=");
  });

  it("keeps Stop and shows one queue action when both follow-up shortcuts queue", () => {
    const html = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: true,
        hasValue: true,
        followUpAction: "queue",
        queueShortcut: "Ctrl+Shift+Enter",
        onSend: vi.fn(),
        onQueue: vi.fn(),
        onStop: vi.fn(),
      }),
    );
    expect(html.match(/data-usage-guide="queue-button"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Stop"');
  });

  it("shows the send in progress on the Send button and keeps Stop and Queue", () => {
    const render = (props: object) =>
      renderToStaticMarkup(
        createElement(ComposerAction, {
          busy: false,
          hasValue: false,
          sendingLabel: "Sending…",
          onSend: vi.fn(),
          onStop: vi.fn(),
          ...props,
        }),
      );
    for (const html of [render({}), render({ disabled: true }), render({ busy: true })]) {
      expect(html).toContain('aria-label="Sending…"');
      expect(html).toContain('aria-busy="true"');
    }
    expect(render({ busy: true })).toContain('aria-label="Stop"');
    // A message typed meanwhile can still be queued.
    const typed = render({ busy: true, hasValue: true, followUpAction: "steer", onQueue: vi.fn() });
    expect(typed).toContain('aria-label="Stop"');
    expect(typed).toContain('aria-label="Queue message"');
    expect(typed.match(/aria-busy="true"/g)).toHaveLength(1);
  });

  it("keeps a blocked Send focusable and exposes its reason without renaming it", () => {
    const blocked = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: false,
        hasValue: true,
        disabled: true,
        blockedReason: "Host unavailable",
        onSend: vi.fn(),
        onStop: vi.fn(),
      }),
    );
    expect(blocked).toContain('aria-label="Send"');
    expect(blocked).toContain('aria-disabled="true"');
    expect(blocked).toContain('aria-description="Host unavailable"');
    expect(blocked).not.toMatch(/ disabled(=|>| )/);
  });

  it("explains an empty Send through the same focusable path", () => {
    const empty = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: false,
        hasValue: false,
        blockedReason: "Choose a model",
        onSend: vi.fn(),
        onStop: vi.fn(),
      }),
    );
    expect(empty).toContain('aria-label="Send"');
    expect(empty).toContain('aria-disabled="true"');
    expect(empty).toContain('aria-description="Choose a model"');
  });

  it.each([false, true])("says that dictation is finishing before it sends (busy: %s)", (busy) => {
    const render = (finishing: boolean) =>
      renderToStaticMarkup(
        createElement(ComposerAction, {
          busy,
          submitting: "send",
          finishing,
          hasValue: true,
          onSend: vi.fn(),
          onStop: vi.fn(),
        }),
      );
    expect(render(true)).toContain("Finishing…");
    expect(render(true)).not.toContain("Sending…");
    expect(render(false)).toContain("Sending…");
  });

  it.each([
    ["steer", "Steer"],
    ["queue", "Queue message"],
  ] as const)("keeps the %s text in place while finalizing dictation", (followUpAction, label) => {
    const html = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy: true,
        hasValue: true,
        followUpAction,
        submitting: "send",
        finishing: true,
        onSend: vi.fn(),
        onStop: vi.fn(),
      }),
    );

    expect(html).toContain('aria-label="Finishing…"');
    expect(html).toContain(`>${label}</span>`);
    expect(html).not.toContain(">Finishing…</span>");
  });

  it("keeps Stop while busy when submitting follow-up text is disabled", () => {
    const typed = renderAction(true, true, false);
    expect(typed).toContain('aria-label="Stop"');
    expect(typed).not.toContain('aria-label="Send"');
  });

  it("names the follow-up by its visible text", () => {
    for (const [followUpAction, name] of [
      ["steer", "Steer"],
      ["queue", "Queue message"],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(ComposerAction, {
          busy: true,
          hasValue: true,
          followUpAction,
          onSend: vi.fn(),
          onStop: vi.fn(),
        }),
      );
      expect(html).toContain(`aria-label="${name}"`);
      expect(html).toContain(`>${name}<`);
      expect(html).not.toContain('aria-label="Send"');
    }
  });

  it.each([false, true])("disables a refused Send and Queue but not Stop (busy: %s)", (busy) => {
    const html = renderToStaticMarkup(
      createElement(ComposerAction, {
        busy,
        hasValue: true,
        followUpAction: "steer",
        refusedReason: "Loading conversation…",
        blockedReason: "Loading conversation…",
        onSend: vi.fn(),
        onQueue: vi.fn(),
        onStop: vi.fn(),
      }),
    );
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(busy ? 2 : 1);
    expect(html).toContain('aria-description="Loading conversation…"');
  });
});
