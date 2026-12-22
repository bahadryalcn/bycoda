// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ProviderStatusGroup } from "./ProviderStatusGroup";
const updateState = vi.hoisted(() => ({
  catalogRefresh: "unchanged",
  failed: false,
  updating: false,
  verifying: false,
}));
vi.mock("../../../integrations/harness/core/availability", () => ({
  hasProbedHarnessAvailability: () => true,
}));
vi.mock("../model/harnessUpdateActions", () => ({
  subscribeHarnessUpdates: () => () => {},
  getHarnessUpdateSnapshot: () => ({
    checking: false,
    runs: {
      codex: updateState.updating
        ? { status: "updating", ...(updateState.verifying ? { verifying: true } : {}) }
        : updateState.failed
          ? {
              status: "failed",
              failure: {
                kind: "stage",
                stage: "version check",
                detail: "Version verification failed",
              },
            }
          : { status: "updated", version: "0.95.0", catalogRefresh: updateState.catalogRefresh },
    },
    checks: [
      {
        harness: "codex",
        installed: "0.94.0",
        latest: "0.95.0",
        status: updateState.catalogRefresh === "initial" ? "behind" : "current",
      },
    ],
  }),
  runHarnessUpdate: vi.fn(),
}));
vi.mock("../../settings/ui/ProviderBinarySettings", () => ({
  ProviderBinaryControl: ({ missing }: { missing: boolean }) =>
    createElement("button", null, missing ? "Set up" : "CLI path"),
}));
it("shows the installed version and update action without a second status mark", () => {
  updateState.catalogRefresh = "initial";
  const html = renderToStaticMarkup(
    createElement(ProviderStatusGroup, {
      harness: "codex",
      available: true,
      checkedAt: null,
      onCheck: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).toContain("provider-cli-status");
  expect(html).toContain("0.94.0");
  // The Update button says it; no second status mark.
  expect(html).not.toContain('role="img"');
  // The latest version rides in the Update button tooltip, not a second visible column.
  expect(html).toContain("0.94.0 → 0.95.0");
  expect(html).toContain("Update</span>");
  expect(html).not.toContain("settings-row");
});
it("keeps unchanged catalogs quiet and preserves genuine refresh failures", () => {
  const render = () =>
    renderToStaticMarkup(
      createElement(ProviderStatusGroup, {
        harness: "codex",
        available: true,
        checkedAt: null,
        onCheck: vi.fn(),
        onSetup: vi.fn(),
      }),
    );
  updateState.catalogRefresh = "unchanged";
  expect(render()).not.toContain("The model list did not change");
  updateState.catalogRefresh = "failed";
  expect(render()).toContain("Model refresh failed");
});
it("offers setup without a meaningless update check for missing CLIs", () => {
  const html = renderToStaticMarkup(
    createElement(ProviderStatusGroup, {
      harness: "hermes",
      available: false,
      checkedAt: Date.now(),
      onCheck: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).not.toContain("now");
  // The Set up action says the CLI is missing; a "Not installed" mark beside it would repeat it.
  expect(html).not.toContain("Not installed");
  expect(html).toContain("Set up");
  expect(html).not.toContain("Check for updates");
});

it("does not call a CLI missing while no check has answered for it", () => {
  for (const [unknown, label] of [
    ["checking", "Checking CLI…"],
    ["unchecked", "Not checked"],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement(ProviderStatusGroup, {
        harness: "codex",
        available: false,
        unknown,
        checkedAt: null,
      }),
    );
    expect(html).toContain(label);
    expect(html).not.toContain("Not installed");
    // The path form stays reachable, but there is no version check to run yet.
    expect(html).toContain("CLI path");
    expect(html).not.toContain("Check for updates");
  }
});

it("omits repeated bulk-check times and explains unavailable release feeds", () => {
  const html = renderToStaticMarkup(
    createElement(ProviderStatusGroup, {
      harness: "antigravity",
      available: true,
      checkedAt: Date.now(),
      onCheck: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).toContain("Unavailable");
  expect(html).not.toContain("Unknown");
  expect(html).not.toContain("Check for updates");
  expect(html).not.toContain("now");
});

it("shows update failure feedback once even when the last version check succeeded", () => {
  updateState.catalogRefresh = "unchanged";
  updateState.failed = true;
  try {
    const html = renderToStaticMarkup(
      createElement(ProviderStatusGroup, {
        harness: "codex",
        available: true,
        checkedAt: null,
        onCheck: vi.fn(),
        onSetup: vi.fn(),
      }),
    );
    expect(html).toContain("Codex updated, but its version could not be verified.");
    expect(html).not.toContain("Version verification failed");
    expect(html).not.toContain('role="img"');
    expect(html).not.toContain("lucide-check");
  } finally {
    updateState.failed = false;
  }
});

it("offers one Retry for the update after it failed", () => {
  updateState.failed = true;
  updateState.catalogRefresh = "initial";
  try {
    const html = renderToStaticMarkup(
      createElement(ProviderStatusGroup, { harness: "codex", available: true, checkedAt: null }),
    );
    expect(html).toContain("Retry</span>");
    expect(html).not.toContain("Update</span>");
  } finally {
    updateState.failed = false;
    updateState.catalogRefresh = "unchanged";
  }
});

it("keeps progress inline and puts Cancel in the check action's place during an update", () => {
  updateState.updating = true;
  updateState.catalogRefresh = "initial";
  try {
    const html = renderToStaticMarkup(
      createElement(ProviderStatusGroup, {
        harness: "codex",
        available: true,
        checkedAt: null,
        onCheck: vi.fn(),
        onSetup: vi.fn(),
      }),
    );
    const document = new DOMParser().parseFromString(html, "text/html");
    const check = document.querySelector('button[aria-label="Check for updates: Codex"]');
    expect(check).toBeNull();
    expect(document.querySelector('button[aria-label="Cancel"]')).not.toBeNull();
    // The progress lives in the action itself; no second status mark beside it.
    expect(document.querySelector('[role="img"][aria-label="Updating…"]')).toBeNull();
    expect(document.querySelector('button[aria-busy="true"]')?.textContent).toContain("Updating…");
  } finally {
    updateState.updating = false;
    updateState.catalogRefresh = "unchanged";
  }
});

it("keeps a disabled check in Cancel's place while the updated CLI is verified", () => {
  updateState.updating = true;
  updateState.verifying = true;
  updateState.catalogRefresh = "initial";
  try {
    const html = renderToStaticMarkup(
      createElement(ProviderStatusGroup, { harness: "codex", available: true, checkedAt: null }),
    );
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(document.querySelector('button[aria-label="Cancel"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Check for updates: Codex"]')).not.toBeNull();
  } finally {
    updateState.updating = false;
    updateState.verifying = false;
    updateState.catalogRefresh = "unchanged";
  }
});

it("does not present a stale installed version for a missing CLI", () => {
  updateState.catalogRefresh = "unchanged";
  const html = renderToStaticMarkup(
    createElement(ProviderStatusGroup, {
      harness: "codex",
      available: false,
      checkedAt: null,
      onCheck: vi.fn(),
      onSetup: vi.fn(),
    }),
  );
  expect(html).not.toContain("Not installed");
  expect(html).toContain("Set up");
  expect(html).not.toContain("0.94.0");
});
