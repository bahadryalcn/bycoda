import { expect, it } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import { syncOwnerFailureText } from "../../sync/model/nativeSyncCompletion";
import { summarizeSync } from "./syncSummary";

const now = 1_000_000_000_000;
const UNREACHABLE = "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";

it("shows a calm synced line, with a relative time when known", () => {
  expect(summarizeSync({ state: "ok", pendingOps: 0 }, now)).toEqual({
    tone: "muted",
    text: "Synced",
  });
  expect(summarizeSync({ state: "ok", lastSyncAt: now - 10_000, pendingOps: 0 }, now)).toEqual({
    tone: "muted",
    text: "Synced now",
  });
  const older = summarizeSync({ state: "ok", lastSyncAt: now - 5 * 60_000, pendingOps: 0 }, now);
  expect(older.tone).toBe("muted");
  expect(older.text).toMatch(/^Synced .*5/);
});

it("maps the quiet states", () => {
  expect(summarizeSync({ state: "syncing", pendingOps: 0 }, now).text).toBe("Syncing…");
  expect(summarizeSync({ state: "idle", pendingOps: 0 }, now).text).toBe("Sync has not run yet");
  expect(summarizeSync({ state: "unsupported", pendingOps: 0 }, now)).toEqual({
    tone: "warning",
    text: "Sync is unavailable. Update bycoda on this computer.",
  });
  // Capabilities not read yet (a cold start, a Host still starting) is no problem to report.
  expect(summarizeSync({ state: "unlinked", pendingOps: 0 }, now)).toEqual({
    tone: "muted",
    text: "Sync has not run yet",
  });
});

it("treats an unreachable or temporary machine as a paused retry, not a failure", () => {
  const paused = {
    tone: "warning",
    text: "Sync is paused because this computer did not answer. It retries automatically.",
  };
  expect(summarizeSync({ state: "error", lastError: UNREACHABLE, pendingOps: 0 }, now)).toEqual(
    paused,
  );
  expect(
    summarizeSync({ state: "error", lastError: "[RPC_TIMEOUT] timed out", pendingOps: 0 }, now),
  ).toEqual(paused);
});

it("shows other errors as danger with sanitized text and an unknown fallback", () => {
  expect(
    summarizeSync({ state: "error", lastError: "Disk full token=abc123", pendingOps: 0 }, now),
  ).toEqual({ tone: "danger", text: "Sync failed: Disk full token …" });
  expect(summarizeSync({ state: "error", pendingOps: 0 }, now).text).toBe(
    "Sync failed: unknown error",
  );
});

it("appends pending changes to every state", () => {
  // The rest of the library syncs, so this is a warning and it stays visible between rounds.
  for (const state of ["ok", "syncing"] as const)
    expect(
      summarizeSync(
        { state, lastSyncAt: now, pendingOps: 1, refused: "value exceeds 64 KiB" },
        now,
      ),
    ).toEqual({
      tone: "warning",
      text: "Some changes did not sync: value exceeds 64 KiB · 1 pending changes",
    });
  // Held back by this computer itself: never a plain "Synced".
  for (const state of ["ok", "syncing"] as const)
    expect(summarizeSync({ state, lastSyncAt: now, pendingOps: 5, held: true }, now)).toEqual({
      tone: "warning",
      text: "Some changes wait until this computer confirms their privacy protection · 5 pending changes",
    });
  expect(summarizeSync({ state: "syncing", pendingOps: 3 }, now).text).toBe(
    "Syncing… · 3 pending changes",
  );
  expect(
    summarizeSync({ state: "error", lastError: UNREACHABLE, pendingOps: 2 }, now).text,
  ).toMatch(/ · 2 pending changes$/);
});

it("keeps a transient wait muted and treats TLS failures as permanent", () => {
  expect(
    summarizeSync(
      { state: "error", lastError: "[HOST_STOPPING] Host is stopping.", pendingOps: 2 },
      now,
      true,
    ),
  ).toEqual({ tone: "muted", text: "Syncing… · 2 pending changes" });
  expect(
    summarizeSync(
      { state: "error", lastError: "[RPC_WS_TLS] Certificate refused", pendingOps: 0 },
      now,
    ).tone,
  ).toBe("danger");
});

it("localizes storage, deadline and wrapped sync causes in non-English locales while keeping muted and unsupported states", async () => {
  try {
    await setLanguagePreference("de");
    const storageCause = "Library sync progress could not be saved in this app. Retry sync.";
    const storage = summarizeSync({ state: "error", lastError: storageCause, pendingOps: 0 }, now);
    expect(storage.tone).toBe("danger");
    expect(storage.text).not.toContain("Library sync progress could not be saved");
    expect(storage.text).not.toContain("Sync failed:");

    const deadlineCause = "Library sync timed out. It will retry later.";
    const deadline = summarizeSync(
      { state: "error", lastError: deadlineCause, pendingOps: 0 },
      now,
    );
    expect(deadline.tone).toBe("danger");
    expect(deadline.text).not.toContain("Library sync timed out");

    const wrapped = syncOwnerFailureText(new Error(storageCause));
    expect(wrapped).not.toContain("Library sync progress could not be saved");
    expect(wrapped).not.toContain("Sync could not start");

    expect(summarizeSync({ state: "unsupported", pendingOps: 0 }, now).tone).toBe("warning");
    expect(
      summarizeSync({ state: "error", lastError: storageCause, pendingOps: 0 }, now, true).tone,
    ).toBe("muted");
  } finally {
    await setLanguagePreference("en");
  }
});
