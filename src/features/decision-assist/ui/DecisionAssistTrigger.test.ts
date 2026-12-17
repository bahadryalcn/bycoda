// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecisionAssistTrigger } from "./DecisionAssistTrigger";
import {
  hasAvailableDecisionAssistSource,
  invalidateDecisionAssistAvailability,
  seedDecisionAssistAvailabilityForTest,
} from "../model/decisionAssistAvailability";
import type { DecisionAssistDraft } from "../model/decisionAssistTypes";
import { buildErrorAssistDraft } from "../model/decisionBuilders";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function sampleDraft(): DecisionAssistDraft {
  return {
    kind: "error",
    state: "Authorization: Bearer secret_token_xyz123\nPath: /Users/alice/repo/index.ts\nHTTP 503",
    choices: {
      transient_retry: "Retry transient failure",
      auth_or_quota: "Check account or quota",
    },
    choiceMeta: {
      transient_retry: { label: "Retry failed turn" },
      auth_or_quota: { label: "Switch model or account" },
    },
  };
}

function findButton(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

describe("DecisionAssistTrigger", () => {
  it("is user-initiated, shows redacted outbound state for further redaction, and never auto-applies", async () => {
    const sendRequest = vi.fn().mockResolvedValue({
      choice: "transient_retry",
      confidence: 0.87,
      status: "ok",
    });
    const onApply = vi.fn();

    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "error",
          label: "Classify error",
          buildDraft: sampleDraft,
          onApply,
          sendRequest,
        }),
      );
    });

    // Zero hidden transmissions on mount.
    expect(sendRequest).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();

    // Clicking trigger opens preview modal without sending yet.
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-decision-assist-trigger="error"]',
    )!;
    await act(async () => {
      trigger.click();
    });
    expect(sendRequest).not.toHaveBeenCalled();

    const textarea = document.querySelector("textarea")!;
    expect(textarea.value).not.toContain("secret_token_xyz123");
    expect(textarea.value).toContain("[REDACTED_TOKEN]");

    // User can redact paths before sending.
    await act(async () => {
      findButton("Redact paths")!.click();
    });
    expect(textarea.value).not.toContain("/Users/alice");
    expect(textarea.value).toContain("[USER_HOME]");

    // Explicit Send invokes the RPC with the redacted state.
    await act(async () => {
      findButton("Send")!.click();
    });
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(sendRequest.mock.calls[0][0].request.state).toContain("[USER_HOME]");
    expect(sendRequest.mock.calls[0][0].request.state).not.toContain("secret_token_xyz123");

    // Result is shown without auto-applying.
    expect(document.body.textContent).toContain("Retry failed turn");
    expect(document.body.textContent).toContain("87%");
    expect(onApply).not.toHaveBeenCalled();

    // Explicit Apply invokes callback and closes dialog.
    await act(async () => {
      findButton("Apply")!.click();
    });
    expect(onApply).toHaveBeenCalledWith("transient_retry");
    expect(document.querySelector('[data-decision-assist-dialog="error"]')).toBeNull();
  });

  it("handles below_threshold and unavailable statuses without offering Apply", async () => {
    const sendRequest = vi
      .fn()
      .mockResolvedValueOnce({ choice: null, confidence: 0.42, status: "below_threshold" })
      .mockResolvedValueOnce({ choice: null, confidence: 0, status: "unavailable" });
    const onApply = vi.fn();

    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "session",
          buildDraft: () => ({
            kind: "session" as const,
            state: "Turns: 4",
            choices: { continue_existing: "Continue", start_new: "Start new" },
          }),
          onApply,
          sendRequest,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });
    expect(document.body.textContent).toContain(
      "No confident suggestion was found for this context.",
    );
    expect(findButton("Apply")).toBeUndefined();
    await act(async () => {
      findButton("Close")!.click();
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });
    expect(document.body.textContent).toContain("Suggestion service is currently unavailable.");
    expect(findButton("Apply")).toBeUndefined();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("shows error details on RPC failure and lets the user retry", async () => {
    const sendRequest = vi
      .fn()
      .mockRejectedValueOnce(new Error("Gateway timeout"))
      .mockResolvedValueOnce({ choice: "start_new", confidence: 0.9, status: "ok" });

    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "session",
          buildDraft: () => ({
            kind: "session" as const,
            state: "Turns: 18",
            choices: { continue_existing: "Continue", start_new: "Start new" },
          }),
          onApply: vi.fn(),
          sendRequest,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });
    expect(document.body.textContent).toContain("Could not get a suggestion.");
    const detailsButton = findButton("Details");
    expect(detailsButton).toBeDefined();
    await act(async () => {
      detailsButton!.click();
    });
    expect(document.body.textContent).toContain("Gateway timeout");

    await act(async () => {
      findButton("Retry")!.click();
    });
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(findButton("Apply")).toBeDefined();
  });

  it("allows canceling an in-flight request and ignores late errors after cancel", async () => {
    let rejectRequest!: (cause: Error) => void;
    const sendRequest = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          rejectRequest = reject;
        }),
    );
    const onApply = vi.fn();

    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "session",
          buildDraft: () => ({
            kind: "session" as const,
            state: "Turns: 12",
            choices: { continue_existing: "Continue", start_new: "Start new" },
          }),
          onApply,
          sendRequest,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });

    const cancelButton = findButton("Cancel")!;
    expect(cancelButton.disabled).toBe(false);
    await act(async () => {
      cancelButton.click();
    });
    expect(document.querySelector('[data-decision-assist-dialog="session"]')).toBeNull();

    await act(async () => {
      rejectRequest(new Error("Late network failure after cancel"));
      await Promise.resolve();
    });

    expect(document.querySelector('[data-decision-assist-dialog="session"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Late network failure after cancel");
    expect(onApply).not.toHaveBeenCalled();
  });

  it("preserves redaction notices from builders, masks and resets choices in parity with preview, and shows apply errors", async () => {
    const sendRequest = vi.fn().mockResolvedValue({
      choice: "transient_retry",
      confidence: 0.91,
      status: "ok",
    });
    const onApply = vi.fn().mockRejectedValueOnce(new Error("Turn is no longer retryable"));

    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "error",
          buildDraft: () => {
            const draft = buildErrorAssistDraft({
              errorText:
                "Authorization: Bearer super_secret_token_42\nFile: C:/Users/alice/app/index.ts",
              canRetry: true,
              labels: {
                transientRetry: "Retry failed turn",
                authOrQuota: "Auth",
                contextOverflow: "Compact",
                toolOrWorkspace: "Tool",
                promptOrModel: "Model",
              },
            });
            return {
              ...draft,
              choices: {
                ...draft.choices,
                tool_or_workspace: "Inspect C:/Users/alice/app/index.ts for alice@example.com",
              },
            };
          },
          onApply,
          sendRequest,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="error"]')!.click();
    });
    expect(document.body.textContent).toContain(
      "Auth tokens and credentials were redacted from the preview.",
    );

    // Mask paths and emails in both state and candidate choices, then reset restores both.
    await act(async () => {
      findButton("Redact paths")!.click();
    });
    const textarea = document.querySelector("textarea")!;
    expect(textarea.value).toContain("[USER_HOME]");
    expect(textarea.value).not.toContain("alice");

    await act(async () => {
      findButton("Reset")!.click();
    });
    expect(textarea.value).toContain("C:/Users/alice/app/index.ts");

    await act(async () => {
      findButton("Redact paths")!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });
    const sentChoices = sendRequest.mock.calls[0][0].request.choices;
    expect(sentChoices.tool_or_workspace).toContain("[USER_HOME]");
    expect(sentChoices.tool_or_workspace).toContain("[REDACTED_EMAIL]");
    expect(sentChoices.tool_or_workspace).not.toContain("alice");

    // Apply rejection surfaces an error notice in the result dialog instead of closing silently.
    await act(async () => {
      findButton("Apply")!.click();
    });
    expect(document.querySelector('[data-decision-assist-dialog="error"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Could not apply “Retry failed turn”.");
  });

  it("closes stale dialogs and discards late responses when scopeKey changes", async () => {
    let resolveRequest!: (value: { choice: string; confidence: number; status: "ok" }) => void;
    const sendRequest = vi.fn(
      () =>
        new Promise<{ choice: string; confidence: number; status: "ok" }>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const onApply = vi.fn();

    const renderWithScope = (scopeKey: string) =>
      createElement(DecisionAssistTrigger, {
        kind: "session",
        scopeKey,
        buildDraft: () => ({
          kind: "session" as const,
          state: `Session ${scopeKey}`,
          choices: { continue_existing: "Continue", start_new: "Start new" },
        }),
        onApply,
        sendRequest,
      });

    await act(async () => {
      root.render(renderWithScope("session-A"));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    await act(async () => {
      findButton("Send")!.click();
    });

    // Switching sessions immediately closes the dialog and invalidates the pending request.
    await act(async () => {
      root.render(renderWithScope("session-B"));
    });
    expect(document.querySelector('[data-decision-assist-dialog="session"]')).toBeNull();

    await act(async () => {
      resolveRequest({ choice: "start_new", confidence: 0.95, status: "ok" });
      await Promise.resolve();
    });
    expect(document.querySelector('[data-decision-assist-dialog="session"]')).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("does not offer Retry when openPreview fails due to invalid draft choices", async () => {
    const sendRequest = vi.fn();
    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "session",
          buildDraft: () => ({
            kind: "session" as const,
            state: "Turns: 1",
            choices: { only_one: "Single choice" },
          }),
          onApply: vi.fn(),
          sendRequest,
        }),
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-decision-assist-trigger="session"]')!.click();
    });
    expect(document.body.textContent).toContain("Could not get a suggestion.");
    expect(findButton("Retry")).toBeUndefined();
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("hides the trigger when the suggestion service is unavailable and shows it when available", async () => {
    invalidateDecisionAssistAvailability();
    seedDecisionAssistAvailabilityForTest({}, false);
    await act(async () => {
      root.render(
        createElement(DecisionAssistTrigger, {
          kind: "error",
          label: "Classify error",
          buildDraft: sampleDraft,
          onApply: vi.fn(),
        }),
      );
    });
    expect(host.querySelector('[data-decision-assist-trigger="error"]')).toBeNull();

    await act(async () => {
      seedDecisionAssistAvailabilityForTest({}, true);
    });
    expect(host.querySelector('[data-decision-assist-trigger="error"]')).not.toBeNull();
    invalidateDecisionAssistAvailability();
  });

  it("matches Host remote-HTTPS eligibility and localOnlyPersonalData rules", () => {
    const remoteApi = {
      id: "src-1",
      kind: "api",
      adapter: "systemone",
      endpoint: "https://api.example.com/v1/systemone",
      status: "ready",
    };
    const localSource = {
      id: "src-local",
      kind: "local",
      adapter: "systemone",
      endpoint: "http://127.0.0.1:8080/v1/systemone",
      status: "ready",
    };
    expect(hasAvailableDecisionAssistSource([], undefined, false)).toBe(false);
    expect(hasAvailableDecisionAssistSource([localSource], undefined, false)).toBe(false);
    expect(hasAvailableDecisionAssistSource([remoteApi], undefined, true)).toBe(false);
    expect(hasAvailableDecisionAssistSource([remoteApi], undefined, false)).toBe(true);
    expect(
      hasAvailableDecisionAssistSource(
        [remoteApi],
        { generic: { sourceIds: ["src-local"] } },
        false,
      ),
    ).toBe(false);
    expect(
      hasAvailableDecisionAssistSource([{ ...remoteApi, status: "stopped" }], undefined, false),
    ).toBe(false);
  });
});
