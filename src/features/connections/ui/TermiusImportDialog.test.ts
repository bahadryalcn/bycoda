// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference, t } from "../../../shared/i18n";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: native.open }));
vi.mock("../model/serverInventory", async (original) => ({
  ...(await original<typeof import("../model/serverInventory")>()),
  refreshServerInventory: native.refresh,
}));

import { TermiusImportDialog } from "./TermiusImportDialog";

let host: HTMLDivElement;
let root: Root;

const preview = (ticket: string) => ({
  ticket,
  warnings: [],
  hosts: [
    {
      sourceId: "host-1",
      name: "Prod EU",
      endpoint: { host: "prod.example", user: "ops", port: 22 },
      group: null,
      tags: [],
      hasKey: false,
      needsPassword: false,
      requiresReview: false,
      warnings: [],
    },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await setLanguagePreference("en");
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);

it("translates a pre-write error, invalidates the failed preview, and allows a fresh scan to succeed", async () => {
  await setLanguagePreference("de");
  native.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "termius_import_preview") {
      const scanCalls = native.invoke.mock.calls.filter(
        ([cmd]) => cmd === "termius_import_preview",
      ).length;
      return preview(scanCalls === 1 ? "ticket-1" : "ticket-2");
    }
    if (command === "termius_import_apply") {
      if (args?.ticket === "ticket-1") {
        throw "Termius data changed after preview. Scan Termius again.";
      }
      return { imported: 1, skipped: 0, keys: 0 };
    }
    if (command === "termius_import_forget") return undefined;
    throw new Error(`Unexpected invoke: ${command}`);
  });

  await act(async () =>
    root.render(createElement(TermiusImportDialog, { servers: [], onClose: vi.fn() })),
  );

  // Initial scan populated preview with ticket-1.
  const importFirst = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("(1)"),
  )!;
  expect(importFirst).toBeDefined();
  await act(async () => importFirst.click());

  // Failed apply must invalidate preview/selection, forget the ticket, and show the localized error.
  expect(native.invoke).toHaveBeenCalledWith("termius_import_forget", { ticket: "ticket-1" });
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toBeTruthy();
  expect(alert?.textContent).not.toContain("Termius data changed after preview");
  expect(alert?.textContent).not.toContain("Import may be incomplete");
  // No repeat Import button exists for the consumed ticket.
  expect(
    [...document.querySelectorAll("button")].some((item) => item.textContent?.includes("(1)")),
  ).toBe(false);

  // Rescan button is directly accessible outside the collapsed disclosure.
  const rescanLabel = t("Scan this computer");
  const rescan = [...document.querySelectorAll("button")].find(
    (item) =>
      item.closest('[role="dialog"]') &&
      !item.closest("details") &&
      item.textContent?.trim() === rescanLabel,
  )!;
  expect(rescan).toBeDefined();
  await act(async () => rescan.click());

  // Fresh scan succeeded with ticket-2 and allows a clean import.
  const importSecond = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("(1)"),
  )!;
  expect(importSecond).toBeDefined();
  await act(async () => importSecond.click());
  expect(native.invoke).toHaveBeenCalledWith("termius_import_apply", {
    ticket: "ticket-2",
    sourceIds: ["host-1"],
    importKeys: true,
  });
  expect(native.refresh).toHaveBeenCalledOnce();
  expect(button("Abbrechen")).toBeUndefined();
});

it("translates every fixed native Termius validation, reader and key sentence in non-English locales", async () => {
  const { termiusText } = await import("../model/termiusImport");
  await setLanguagePreference("de");
  const sentences = [
    "Migration preview identity is already in use",
    "Migration import is already in progress",
    "Close another migration preview and try again",
    "Select valid records from the migration preview",
    "Invalid SSH endpoint; this record cannot be imported",
    "Migration preview is busy",
    "Termius contains an invalid server name",
    "Review proxy or host-chain settings before importing this record",
    "Connection store is locked",
    "Could not find application data",
    "Server metadata is too large or invalid",
    "Invalid SSH host or port",
    "Invalid SSH username",
    "Could not find the Termius profile folder",
    "Termius data not found. Choose its profile folder.",
    "Could not read Termius data",
    "Could not read Termius data. Close Termius and try again.",
    "Termius data must not contain symbolic links",
    "Termius data exceeds the migration size limit",
    "Termius record is nested too deeply",
    "Unsupported Termius record value. Update the migration reader.",
    "A Termius record could not be decoded. No records were imported.",
    "A compressed Termius record is invalid. No records were imported.",
    "Termius record has no stable identifier",
    "Invalid encrypted Termius field",
    "Termius data could not be decrypted with this account's local key",
    "Invalid text in Termius data",
    "Unsupported Termius encryption version. No records were imported.",
    "Invalid Termius local key",
    "Invalid SSH port in Termius",
    "SSH key could not be linked",
    "Termius contains too many hosts for one migration",
    "Termius local key is not a supported 32-byte key",
    "Termius local key not found. Open Termius with this Windows account first.",
    "Invalid Termius local key record",
    "The system keychain did not respond. Unlock it or answer its access prompt, then try the import again.",
    "The system keychain tool (security) was not found, so the Termius local key could not be read. Install it and try the import again.",
    "The system keychain tool (secret-tool) was not found, so the Termius local key could not be read. Install it and try the import again.",
    "Termius local key was not available from the system keychain",
    "SSH key destination must not be a link",
    "Could not inspect SSH key destination",
    "Could not create the private SSH key folder",
    "Could not protect the SSH key folder",
    "Windows did not identify the SSH key owner in time. Try the import again.",
    "Could not identify the SSH key owner",
    "Termius key is not a supported private key file",
    "Could not save the imported SSH key",
    "Could not verify the existing imported SSH key",
    "Imported SSH key destination already contains different data",
  ];
  for (const sentence of sentences) {
    expect(termiusText(sentence)).not.toBe(sentence);
  }
  const incomplete = termiusText(
    "Could not save the imported SSH key Import may be incomplete. Scan Termius again before trying again.",
  );
  expect(incomplete).not.toContain("Could not save the imported SSH key");
  expect(incomplete).not.toContain("Import may be incomplete");
});
