// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  options: vi.fn(),
}));

vi.mock("../../messaging/public/mailMentions", () => ({
  mailMentionOptions: (...args: unknown[]) => mocks.options(...args),
}));

import { useComposerMailMentions } from "./useComposerMailMentions";

const REF_A = "550e8400-e29b-41d4-a716-446655440000_1_0123456789abcdef0123456789abcdef";
const REF_B = "11111111-2222-3333-4444-555555555555_2_fedcba9876543210fedcba9876543210";

let latest: ReturnType<typeof useComposerMailMentions>;
let container: HTMLDivElement;
let root: Root;

function Probe({
  active,
  query,
  available,
}: {
  active: boolean;
  query: string;
  available: boolean;
}) {
  latest = useComposerMailMentions({ active, query, available });
  return createElement("div", {
    "data-loading": String(latest.loading),
    "data-failed": String(latest.failed),
    "data-scoped": String(latest.scoped),
    "data-rows": latest.rows.map((row) => row.relative).join(","),
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mocks.options.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows the Mail shortcut on unscoped queries without loading mailbox results", async () => {
  for (const query of ["", "ma", "email"]) {
    await act(async () => {
      root.render(createElement(Probe, { active: true, query, available: true }));
    });
    expect(latest.scoped).toBe(false);
    expect(latest.loading).toBe(false);
    expect(latest.rows.map((row) => row.relative)).toEqual(["mail:"]);
  }
  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "invoice", available: true }));
    vi.advanceTimersByTime(500);
  });
  expect(latest.rows).toEqual([]);
  expect(mocks.options).not.toHaveBeenCalled();
});

it("loads mailbox results only in explicit @mail: or @email: scope and passes text after colon", async () => {
  mocks.options.mockResolvedValue([
    { token: `@mail:${REF_A}`, title: "Invoice", subtitle: "billing@acme.com" },
  ]);

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:", available: true }));
    await Promise.resolve();
  });
  expect(mocks.options).toHaveBeenCalledTimes(1);
  expect(mocks.options.mock.calls[0]?.[0]).toBe("");
  expect(mocks.options.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  expect(latest.scoped).toBe(true);
  expect(latest.loading).toBe(false);
  expect(latest.rows.map((row) => row.name)).toEqual(["Invoice"]);

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "email:budget", available: true }));
  });
  expect(latest.loading).toBe(true);
  expect(latest.rows).toEqual([]);
  await act(async () => {
    vi.advanceTimersByTime(150);
    await Promise.resolve();
  });
  expect(mocks.options).toHaveBeenCalledTimes(2);
  expect(mocks.options.mock.calls[1]?.[0]).toBe("budget");
  expect(latest.loading).toBe(false);
  expect(latest.rows.map((row) => row.name)).toEqual(["Invoice"]);
});

it("aborts and discards stale searches when the query changes", async () => {
  let resolveFirst!: (value: { token: string; title: string; subtitle: string }[]) => void;
  let resolveSecond!: (value: { token: string; title: string; subtitle: string }[]) => void;
  const signals: AbortSignal[] = [];
  mocks.options
    .mockImplementationOnce((_query: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    })
    .mockImplementationOnce((_query: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((resolve) => {
        resolveSecond = resolve;
      });
    });

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:inv", available: true }));
  });
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(signals[0]?.aborted).toBe(false);

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:invoice", available: true }));
  });
  expect(signals[0]?.aborted).toBe(true);

  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  expect(signals[1]?.aborted).toBe(false);

  // Stale first response resolves late and must not overwrite or display.
  await act(async () => {
    resolveFirst([{ token: `@mail:${REF_A}`, title: "Stale", subtitle: "old@acme.com" }]);
    await Promise.resolve();
  });
  expect(latest.rows).toEqual([]);
  expect(latest.loading).toBe(true);

  await act(async () => {
    resolveSecond([{ token: `@mail:${REF_B}`, title: "Fresh Invoice", subtitle: "new@acme.com" }]);
    await Promise.resolve();
  });
  expect(latest.loading).toBe(false);
  expect(latest.rows.map((row) => row.name)).toEqual(["Fresh Invoice"]);
});

it("purges results and aborts in-flight searches when unavailable (locked, disabled, or remote)", async () => {
  const signals: AbortSignal[] = [];
  mocks.options.mockImplementation((_query: string, signal: AbortSignal) => {
    signals.push(signal);
    return Promise.resolve([
      { token: `@mail:${REF_A}`, title: "Confidential", subtitle: "ceo@acme.com" },
    ]);
  });

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:", available: true }));
    await Promise.resolve();
  });
  expect(latest.rows.map((row) => row.name)).toEqual(["Confidential"]);

  // Becoming unavailable immediately hides rows and stops all reads.
  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:", available: false }));
  });
  expect(latest.available).toBe(false);
  expect(latest.scoped).toBe(false);
  expect(latest.loading).toBe(false);
  expect(latest.rows).toEqual([]);
  expect(signals[0]?.aborted).toBe(true);
});

it("reports load failures and retries on demand", async () => {
  mocks.options
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([{ token: `@mail:${REF_A}`, title: "Recovered", subtitle: "a@b.com" }]);

  await act(async () => {
    root.render(createElement(Probe, { active: true, query: "mail:", available: true }));
    await Promise.resolve();
  });
  expect(latest.failed).toBe(true);
  expect(latest.loading).toBe(false);
  expect(latest.rows).toEqual([]);

  await act(async () => {
    latest.retry();
    await Promise.resolve();
  });
  expect(latest.failed).toBe(false);
  expect(latest.rows.map((row) => row.name)).toEqual(["Recovered"]);
});
