import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { ActivityOverview } from "../../activity";

const state = vi.hoisted(() => ({
  overview: {
    source: "machines",
    scope: "machines",
    setScope: () => {},
    canChooseScope: false,
    summary: null,
    failed: false,
    fallback: false,
    stale: false,
    machines: [],
    devices: [],
  } as ActivityOverview,
}));

vi.mock("../../activity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../activity")>()),
  useActivityOverview: () => state.overview,
}));

import { UsageActiveTime } from "./UsageActiveTime";

const totals = { today: 25, week: 80, month: 200, year: 500, last7Days: [] };

beforeEach(() => {
  state.overview = {
    source: "machines",
    scope: "machines",
    setScope: () => {},
    canChooseScope: false,
    summary: null,
    failed: false,
    fallback: false,
    stale: false,
    machines: [],
    devices: [],
  };
});

it("keeps loading quiet, shows unavailable when failed with no data, and shows fallback or stale status when totals exist", () => {
  // Loading (no data, no failure) stays quiet.
  const loading = renderToStaticMarkup(createElement(UsageActiveTime));
  expect(loading).not.toContain("Active time is unavailable");
  expect(loading).not.toContain("Account unavailable");
  expect(loading).not.toContain("Could not refresh active time");

  // Hard failure with no data.
  state.overview = { ...state.overview, failed: true };
  const failed = renderToStaticMarkup(createElement(UsageActiveTime));
  expect(failed).toContain("Active time is unavailable right now.");

  // Cloud failure falling back to local machine.
  state.overview = {
    ...state.overview,
    source: "machines",
    scope: "all",
    canChooseScope: true,
    summary: totals,
    failed: false,
    fallback: true,
    stale: false,
    machines: [{ id: "local", name: "This machine", local: true, status: "ok", totals }],
  };
  const fallback = renderToStaticMarkup(createElement(UsageActiveTime));
  expect(fallback).toContain("25m");
  expect(fallback).toContain("Account unavailable: This computer only");

  // Retained cloud totals after failed refresh.
  state.overview = {
    ...state.overview,
    source: "cloud",
    scope: "all",
    canChooseScope: true,
    summary: totals,
    failed: false,
    fallback: false,
    stale: true,
  };
  const stale = renderToStaticMarkup(createElement(UsageActiveTime));
  expect(stale).toContain("25m");
  expect(stale).toContain("Could not refresh active time. Showing last loaded totals.");

  // Clean recovered state clears status note.
  state.overview = { ...state.overview, stale: false };
  const recovered = renderToStaticMarkup(createElement(UsageActiveTime));
  expect(recovered).not.toContain("Could not refresh active time");
  expect(recovered).not.toContain("Account unavailable");
});
