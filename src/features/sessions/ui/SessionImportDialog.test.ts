// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportCandidate } from "../../../platform/tauri/sessionImport";
import { SessionImportDialog } from "./SessionImportDialog";
import type { SessionImportContext } from "../import/importModel";

const privacy = vi.hoisted(() => ({
  fail: null as null | "before" | "after",
}));
vi.mock("../../group-lock/model/roomPrivacyProjection", async (original) => {
  const actual = await original<typeof import("../../group-lock/model/roomPrivacyProjection")>();
  return {
    ...actual,
    withRoomPrivacyMutation: async <T>(
      mutate: Parameters<typeof actual.withRoomPrivacyMutation<T>>[0],
    ) => {
      if (privacy.fail === "before") throw new Error("Room privacy projection unavailable");
      const result = await actual.withRoomPrivacyMutation(mutate);
      if (privacy.fail === "after") throw new Error("Room privacy reconciliation failed");
      return result;
    },
  };
});
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  invoke,
  convertFileSrc: (path: string) => path,
}));
// The Host stores imports; route its RPCs through the same spy the discovery commands use.
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  refreshLocalHostSessions: async () => {},
  localHostRequest: async (method: string, params: Record<string, unknown>) =>
    method === "sessions.importKeys"
      ? invoke("session_import_keys")
      : method === "sessions.import"
        ? invoke("session_import", params)
        : undefined,
}));

function candidate(overrides: Partial<ImportCandidate>): ImportCandidate {
  return {
    provider: "claude",
    path: "C:/store/a.jsonl",
    providerSessionId: "conv-a",
    cwd: "G:\\Projects\\app",
    cwdExists: true,
    resumable: true,
    firstPrompt: "Fix the login bug",
    startedAt: 1_700_000_000_000,
    lastAt: 1_700_000_100_000,
    sizeBytes: 2048,
    kind: "interactive",
    model: null,
    archived: false,
    ...overrides,
  };
}

const candidates = [
  candidate({}),
  candidate({
    provider: "codex",
    providerSessionId: "thread-b",
    cwd: "C:\\Users\\me\\old-thing",
    cwdExists: false,
    firstPrompt: "Explain the schema",
    lastAt: 1_600_000_000_000,
  }),
  candidate({
    providerSessionId: "conv-exec",
    firstPrompt: "Run the nightly job",
    kind: "exec",
  }),
];

let root: Root;
let container: HTMLDivElement;

async function render(initialContext?: SessionImportContext) {
  await act(async () => {
    root.render(
      createElement(SessionImportDialog, {
        onClose: vi.fn(),
        onImported: vi.fn(),
        initialContext,
      }),
    );
  });
  await act(async () => undefined);
}

const text = () => document.body.textContent ?? "";
const buttonWith = (label: string) =>
  [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label),
  ) as HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  privacy.fail = null;
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case "import_discover":
        return {
          candidates,
          filesScanned: 3,
          filesSkipped: 0,
          elapsedMs: 5,
        };
      case "session_import_keys":
        return [];
      case "import_read_claude":
        return {
          text: JSON.stringify({
            type: "user",
            message: { role: "user", content: "Fix the login bug" },
          }),
          truncated: false,
          totalRecords: 1,
          keptRecords: 1,
          oversizeSkipped: 0,
        };
      case "import_read_codex":
        return {
          entries: [{ kind: "user", at: 1, text: "Explain the schema" }],
          truncated: false,
          dropped: 0,
          oversizeSkipped: 0,
        };
      case "import_placeholder_dir":
        return "C:/app/imported-history/Missing folder - old-thing";
      case "session_import":
        return {};
      default:
        return undefined;
    }
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("SessionImportDialog", () => {
  it("keeps the prompt recoverable and lets metadata size to its contents", async () => {
    await render();
    const row = [...document.querySelectorAll("li")].find((item) =>
      item.textContent?.includes("Fix the login bug"),
    )!;

    const prompt = [...row.querySelectorAll("[data-tooltip-owner]")].find(
      (item) => item.textContent === "Fix the login bug",
    );
    expect(prompt?.hasAttribute("data-truncate")).toBe(true);
    expect(prompt?.classList.contains("flex-1")).toBe(true);
    const metadata = [...row.querySelectorAll(".whitespace-nowrap")];
    expect(metadata).toHaveLength(2);
    expect(row.closest("ul")?.classList.contains("@container/import-rows")).toBe(true);
    expect(metadata[1].classList.contains("@max-[480px]/import-rows:hidden")).toBe(true);
    for (const value of metadata) {
      expect([...value.classList].some((token) => token.startsWith("w-"))).toBe(false);
    }
  });

  it("opens /resume import scoped to its provider and folder", async () => {
    const scoped = candidate({
      provider: "codex",
      providerSessionId: "scoped-thread",
      cwd: "G:/Projects/app",
      firstPrompt: "Continue this project",
    });
    invoke.mockImplementation(async (command: string) => {
      if (command === "import_discover")
        return {
          candidates: [...candidates, scoped],
          filesScanned: 4,
          filesSkipped: 0,
          elapsedMs: 5,
        };
      if (command === "session_import_keys") return [];
      return undefined;
    });
    await render({ cwd: "G:/Projects/app", provider: "codex" });
    expect(text()).toContain("Continue this project");
    expect(text()).not.toContain("Fix the login bug");
    expect(text()).not.toContain("Explain the schema");
    expect(text()).toContain("1 conversation in 1 folder will be imported");
    // Its provider's group is open; the other provider's group stays closed.
    expect(buttonWith("Codex").getAttribute("aria-expanded")).toBe("true");
    expect(buttonWith("Claude Code").getAttribute("aria-expanded")).toBe("false");
  });
  it("lists conversations by folder, hiding automation runs by default", async () => {
    await render();
    expect(text()).toContain("Fix the login bug");
    // The folder that no longer exists sits in a closed group and starts unselected.
    expect(text()).toContain("Missing folders (1)");
    expect(text()).not.toContain("Explain the schema");
    expect(text()).not.toContain("Run the nightly job");
    expect(text()).toContain("2 folders, 2 conversations");
    expect(text()).toContain("1 conversation in 1 folder will be imported");

    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Conversation filters"]')!
        .click(),
    );
    const toggle = document.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Show automation runs"]',
    )!;
    await act(async () => toggle.click());
    expect(text()).toContain("Run the nightly job");
    expect(text()).toContain("automation");
    // Automation runs are shown but not selected for import.
    expect(text()).toContain("1 conversation in 1 folder will be imported");
  });

  it("groups by provider and filters by root folder", async () => {
    await render();
    await act(async () => buttonWith("Missing folders (1)").click());
    expect(text()).toContain("Explain the schema");
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Root folder: All folders"]')!.click(),
    );
    await act(async () =>
      document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')[1].click(),
    );
    expect(text()).toContain("Fix the login bug");
    expect(text()).not.toContain("Explain the schema");
    // Closing a provider group hides its conversations without filtering them out.
    await act(async () => buttonWith("Claude Code").click());
    expect(text()).not.toContain("Fix the login bug");
    expect(text()).toContain("1 conversation in 1 folder will be imported");
  });

  it("lists every provider with conversations as its own group", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "import_discover")
        return {
          candidates: [
            ...candidates,
            candidate({
              provider: "opencode",
              providerSessionId: "ses_1",
              firstPrompt: "Add a test",
            }),
            candidate({
              provider: "openclaw",
              providerSessionId: "s1",
              resumable: false,
              firstPrompt: "Plan my week",
            }),
          ],
          filesScanned: 5,
          filesSkipped: 0,
          elapsedMs: 5,
        };
      if (command === "session_import_keys") return [];
      return undefined;
    });
    await render();
    for (const label of ["Claude Code", "Codex", "OpenCode", "OpenClaw"]) {
      expect(buttonWith(label)).toBeTruthy();
    }
    // With more than two providers the groups start closed, selection intact.
    expect(text()).not.toContain("Add a test");
    expect(text()).toContain("3 conversations in 1 folder will be imported");
    await act(async () => buttonWith("OpenCode").click());
    expect(text()).toContain("Add a test");
  });

  it("clears the common search field through the native event path without losing discovery candidates", async () => {
    await render();
    const field = document.querySelector<HTMLInputElement>('[aria-label="Filter sessions"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        "not-a-fixture-match",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(text()).toContain("Nothing matches these filters.");
    const clear = document.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!;
    await act(async () => clear.click());
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(text()).toContain("Fix the login bug");
    expect(text()).toContain("Missing folders (1)");
  });
  it("imports the selection and reports what happened", async () => {
    await render();
    // Missing folders start unselected; choose that group explicitly.
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('input[aria-label="Select all missing Codex folders"]')!
        .click(),
    );
    const importButton = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Import 2"),
    ) as HTMLButtonElement;
    await act(async () => importButton.click());
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(text()).toContain("Import finished");
    });
    expect(text()).toContain("Imported conversations: 2");
    const imported = invoke.mock.calls
      .filter(([command]) => command === "session_import")
      .map(
        ([, args]) =>
          args.session as {
            id: string;
            cwd: string;
            providerSessionId?: string;
          },
      );
    expect(imported.map((s) => s.id).sort()).toEqual(["imp-claude-conv-a", "imp-codex-thread-b"]);
    // The conversation whose folder is gone is filed under the placeholder
    // and carries no resume binding.
    const missing = imported.find((s) => s.id === "imp-codex-thread-b");
    expect(missing?.cwd).toBe("C:/app/imported-history/Missing folder - old-thing");
    expect(missing?.providerSessionId).toBeUndefined();
    expect(imported.find((s) => s.id === "imp-claude-conv-a")?.providerSessionId).toBe("conv-a");
  });

  it.each(["import_discover", "session_import_keys"] as const)(
    "offers Close and Retry on %s failure and recovers candidates in place",
    async (failingCommand) => {
      let failedOnce = false;
      const baseImpl = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === failingCommand && !failedOnce) {
          failedOnce = true;
          throw new Error(`${failingCommand} failed`);
        }
        return baseImpl(command, args);
      });
      const onClose = vi.fn();
      await act(async () => {
        root.render(
          createElement(SessionImportDialog, {
            onClose,
            onImported: vi.fn(),
          }),
        );
      });
      await act(async () => undefined);

      expect(text()).toContain("Could not read this computer’s conversation history.");
      expect(buttonWith("Close")).toBeDefined();
      expect(buttonWith("Retry")).toBeDefined();

      await act(async () => buttonWith("Retry").click());
      await vi.waitFor(async () => {
        await act(async () => undefined);
        expect(text()).toContain("Fix the login bug");
      });
      await act(async () => buttonWith("Close").click());
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["before", 0],
    ["after", 1],
  ] as const)(
    "preserves read-only, truncated, and actual registered project counts when grouping fails %s registration",
    async (phase, expectedProjects) => {
      localStorage.setItem(
        "bycoda.recentProjects",
        JSON.stringify([{ path: "G:/Projects/app", openedAt: 1 }]),
      );
      privacy.fail = phase;
      const baseImpl = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
        if (command === "import_read_claude") {
          return {
            text: JSON.stringify({
              type: "user",
              message: { role: "user", content: "Fix the login bug" },
            }),
            truncated: true,
            totalRecords: 50,
            keptRecords: 1,
            oversizeSkipped: 0,
          };
        }
        return baseImpl(command, args);
      });

      await render();
      await act(async () =>
        document
          .querySelector<HTMLInputElement>('input[aria-label="Select all missing Codex folders"]')!
          .click(),
      );
      const importButton = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith("Import 2"),
      ) as HTMLButtonElement;
      await act(async () => importButton.click());
      await vi.waitFor(async () => {
        await act(async () => undefined);
        expect(text()).toContain("Import finished");
      });

      expect(text()).toContain("Imported conversations: 2.");
      expect(text()).toContain("Read-only conversations: 1.");
      expect(text()).toContain("Large conversations: 1.");
      if (expectedProjects > 0) {
        expect(text()).toContain(`Folders added to the sidebar: ${expectedProjects}`);
        expect(text()).toContain(
          "Imported conversations and folders were saved, but sidebar updates could not be completed.",
        );
        expect(text()).not.toContain("their folders could not be added to the sidebar");
      } else {
        expect(text()).not.toContain("Folders added to the sidebar:");
        expect(text()).toContain(
          "Imported conversations were stored, but their folders could not be added to the sidebar.",
        );
      }
    },
  );
});
