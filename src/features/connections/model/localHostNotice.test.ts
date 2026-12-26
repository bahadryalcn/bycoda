import { expect, it } from "vitest";
import { localHostNotice, localHostVersionMismatch } from "./localHostNotice";

const BUSY = "Could not check whether the host is busy.";
const deferred = (installed: string | null, bundled: string | null, message = BUSY) => ({
  state: "deferred",
  installed,
  bundled,
  message,
});

it("says nothing when the equal-version deferred host was verified or is still being checked", () => {
  expect(localHostNotice(deferred("0.7.7", "0.7.7"), "ok")).toBeNull();
  expect(localHostNotice(deferred("0.7.7", "0.7.7"), "pending")).toBeNull();
});

it("says the host could not be verified when versions match but no descriptor answered", () => {
  expect(localHostNotice(deferred("0.7.7", "0.7.7"), "unavailable")).toEqual({
    tone: "info",
    title: "Could not verify bycoda on this computer.",
    details: ["It continues when bycoda can be restarted safely."],
  });
});

it("reports a waiting update with both versions and the mapped reason", () => {
  expect(localHostNotice(deferred("0.5.53", "0.5.54"), "ok")).toEqual({
    tone: "info",
    title: "A bycoda update is waiting.",
    details: [
      "This computer runs bycoda 0.5.53. This app includes 0.5.54.",
      "It continues when bycoda can be restarted safely.",
    ],
    canUpdateNow: true,
  });
  const unknown = localHostNotice(
    deferred(null, "0.5.54", "Another host update is being installed."),
    "ok",
  );
  expect(unknown?.title).toBe("A bycoda update is waiting.");
  expect(unknown?.details).toEqual(["Another bycoda update is being installed."]);
  // Another installer owns the Host: a second one must not be offered.
  expect(unknown?.canUpdateNow).toBe(false);
});

it("warns when the update failed and shows versions only when they differ", () => {
  const failed = { state: "failed", installed: "1", bundled: "2", message: "Disk full" };
  expect(localHostNotice(failed, "ok")).toMatchObject({
    canUpdateNow: true,
    tone: "warning",
    title: "bycoda on this computer could not be updated.",
    details: ["This computer runs bycoda 1. This app includes 2."],
    raw: "Disk full",
  });
  expect(localHostNotice({ ...failed, installed: "2" }, "ok")).toMatchObject({
    details: [],
    raw: "Disk full",
  });
});

it("keeps the mismatch warnings ahead of update state", () => {
  expect(localHostNotice(deferred("1", "1"), "capabilities")?.details[0]).toContain(
    "does not support managed workspace",
  );
  expect(localHostNotice(null, "identity")?.details[0]).toBe(
    "The running version of bycoda comes from a different source than the version bundled with this app.",
  );
});

it("is silent for settled states", () => {
  expect(localHostNotice(null, "pending")).toBeNull();
  expect(localHostNotice({ state: "current" }, "ok")).toBeNull();
});

it("names the side that must be updated when the versions differ", () => {
  expect(localHostVersionMismatch(deferred("0.7.7", "0.7.8"))).toEqual({
    installed: "0.7.7",
    bundled: "0.7.8",
    update: "host",
  });
  // Numeric, not lexical: 0.7.10 is newer than 0.7.9, and only a newer app can match it.
  expect(
    localHostVersionMismatch({ state: "current", installed: "0.7.10", bundled: "0.7.9" }),
  ).toMatchObject({ update: "app" });
  expect(localHostVersionMismatch(deferred("0.7.8", "0.7.8"))).toBeNull();
  expect(localHostVersionMismatch(deferred(null, "0.7.8"))).toBeNull();
  // An older Host that is not waiting on the installer is being handled already.
  expect(
    localHostVersionMismatch({ state: "upgraded", installed: "0.7.7", bundled: "0.7.8" }),
  ).toBeNull();
  expect(
    localHostVersionMismatch(deferred("0.7.7", "0.7.8", "Another host update is being installed.")),
  ).toBeNull();
});
