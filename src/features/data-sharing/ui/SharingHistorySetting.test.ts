// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dataTransfers, jsonSharingFile, type SharingPermission } from "../model/transfers";
import { SharingDetailsView } from "./SharingDetailsView";
import { SharingHistorySetting } from "./SharingHistorySetting";

const autoPermission: SharingPermission = { load: () => "auto", save: () => true };

let container: HTMLDivElement;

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
  localStorage.clear();
  dataTransfers.accountChanged(null);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dataTransfers.accountChanged(null);
  localStorage.clear();
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("explains retention limits and distinguishes unavailable previews from recent and empty file lists", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Seed a persisted receipt from a prior session (metadata only, no in-memory files).
  localStorage.setItem(
    "bycoda.data-sharing.history.v1",
    JSON.stringify([
      {
        id: "restored-receipt",
        kind: "diagnostics",
        destination: "https://account.test/v1/diagnostics/restored",
        sentAt: Date.UTC(2026, 10, 9, 12, 0, 0),
        accountId: "account-a",
      },
    ]),
  );
  dataTransfers.accountChanged("account-a");

  // Record 6 in-session receipts so the 1st sent (oldest of the 6) becomes the 6th entry with files dropped.
  for (let i = 1; i <= 6; i += 1) {
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 10, 12, 0, i)));
    await dataTransfers.run(
      {
        kind: "diagnostics",
        destination: `https://account.test/v1/diagnostics/run-${i}`,
        files: i === 6 ? [] : [jsonSharingFile(`run-${i}.json`, { run: i })],
        linkedToAccount: true,
      },
      autoPermission,
      async () => undefined,
    );
  }

  const root = createRoot(container);
  try {
    act(() => root.render(createElement(SharingHistorySetting)));
    const viewBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "View history",
    )!;
    act(() => viewBtn.click());

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("30");
    expect(dialog.textContent).toContain("5");

    // Expand all receipt disclosures (ordered newest first: run-6 [empty files], run-5..run-2 [with files], run-1 [6th -> dropped], restored [7th -> no files]).
    const disclosures = [...dialog.querySelectorAll<HTMLDetailsElement>("details")].filter(
      (node) => !node.parentElement?.closest("details"),
    );
    expect(disclosures).toHaveLength(7);
    for (const disclosure of disclosures) {
      act(() => disclosure.querySelector("summary")?.click());
    }

    // run-6 (index 0) had an explicit empty file list -> no unavailable preview note.
    expect(disclosures[0]?.textContent).toContain("run-6");
    expect(disclosures[0]?.textContent).not.toContain("File preview is unavailable");

    // run-5 (index 1) is a recent entry -> shows its file name and no unavailable note.
    expect(disclosures[1]?.textContent).toContain("run-5.json");
    expect(disclosures[1]?.textContent).not.toContain("File preview is unavailable");

    // run-1 (index 5, the 6th entry) dropped its preview -> shows unavailable note.
    expect(disclosures[5]?.textContent).toContain("run-1");
    expect(disclosures[5]?.textContent).toContain("File preview is unavailable");

    // restored receipt (index 6) has no stored payload -> shows unavailable note.
    expect(disclosures[6]?.textContent).toContain("restored");
    expect(disclosures[6]?.textContent).toContain("File preview is unavailable");
  } finally {
    act(() => root.unmount());
  }
});

it("keeps SharingDetailsView free of history unavailable copy when no note is passed", () => {
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(SharingDetailsView, {
          destination: "https://account.test/v1/diagnostics/reports",
          linkedToAccount: true,
          files: [],
        }),
      ),
    );
    expect(container.textContent).toContain("https://account.test/v1/diagnostics/reports");
    expect(container.textContent).not.toContain("File preview is unavailable");
  } finally {
    act(() => root.unmount());
  }
});
