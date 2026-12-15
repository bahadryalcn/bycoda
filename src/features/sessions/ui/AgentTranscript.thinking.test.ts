// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ActivityThinkingRow } from "./AgentTranscriptActivity";
import { AgentTranscript } from "./AgentTranscript";
import { holdRemoteStopping } from "../../connections/model/remoteTurnStop";
import { setLanguagePreference, t } from "../../../shared/i18n";

it("hides thinking immediately on Stop and restores it if the same run is still active", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let release: (() => void) | undefined;
  try {
    await act(async () =>
      root.render(
        createElement(AgentTranscript, {
          sessionId: "stop-view",
          busy: true,
          blocks: [
            { id: "u", role: "user", text: "Continue", startedAt: Date.now() },
            { id: "r", role: "reasoning", text: "Thinking…", streaming: true },
          ],
        }),
      ),
    );
    expect(container.textContent).toContain(t("Thinking…"));
    act(() => {
      release = holdRemoteStopping("stop-view");
    });
    expect(container.textContent).not.toContain(t("Thinking…"));
    expect(container.textContent).not.toContain(t("Stopped by you"));
    act(() => release?.());
    expect(container.textContent).toContain(t("Thinking…"));
  } finally {
    release?.();
    await act(async () => root.unmount());
  }
});

it("shows a localized generic heading when reasoning is open and restores its collapsed preview", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await setLanguagePreference("tr");
  try {
    await act(async () =>
      root.render(
        createElement(ActivityThinkingRow, {
          expandable: true,
          block: { id: "think", role: "reasoning", text: "First paragraph.\n\nMore detail." },
        }),
      ),
    );
    const button = container.querySelector("summary")!;
    expect(button.textContent).toContain("First paragraph.");
    await act(async () => button.click());
    expect(button.textContent).toContain(t("Thinking…"));
    expect(button.textContent).not.toContain("First paragraph.");
    expect(container.textContent?.match(/First paragraph\./g)).toHaveLength(1);
    await act(async () => button.click());
    expect(button.textContent).toContain("First paragraph.");
  } finally {
    await act(async () => root.unmount());
    await setLanguagePreference("en");
  }
});
