// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanShareResult } from "../../../../shared/model/host-contracts/usage-plan-share";

const { usePlanShareMock } = vi.hoisted(() => ({ usePlanShareMock: vi.fn() }));
vi.mock("../../model/planShareQuery", () => ({ usePlanShare: usePlanShareMock }));

import { PlanShareList } from "./PlanShareList";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  usePlanShareMock.mockReset();
});

function makeResult(
  overrides: Omit<Partial<PlanShareResult>, "coverage"> & {
    coverage?: Partial<PlanShareResult["coverage"]>;
  } = {},
): PlanShareResult {
  const { coverage, ...rest } = overrides;
  return {
    environmentId: "env-local",
    sampledAt: 1_700_000_000_000,
    window: "fiveHour",
    estimate: true,
    coverage: {
      pricing: "list-prices",
      filesScanned: 12,
      truncated: false,
      ...coverage,
    },
    accounts: [
      {
        account: "claude:default",
        status: "ok",
        window: { startMs: 1_699_982_000_000, resetsAt: 1_700_000_000_000 },
        observedPercent: 40,
        explainedPercent: 30,
        untrackedPercent: 10,
        unobservedTailPercent: 0,
        calibration: { basis: "costUsd", percentPerUnit: 1, intervals: 2 },
        jobs: [
          {
            sessionId: "sess-12345678",
            label: "monocode",
            estimatedPercent: 30,
            partial: true,
            tokens: 10_000,
            costUsd: 0.5,
          },
        ],
        jobsOmitted: 0,
      },
    ],
    ...rest,
  };
}

async function renderList(result: PlanShareResult) {
  usePlanShareMock.mockReturnValue({
    supported: true,
    loading: false,
    error: undefined,
    result,
    refetch: vi.fn(),
  });
  await act(async () => {
    root.render(
      createElement(PlanShareList, {
        machineId: "local",
        host: { name: "This computer", local: true },
        supported: true,
        window: "fiveHour",
      }),
    );
  });
}

describe("PlanShareList coverage disclosures", () => {
  it("shows no coverage caveats on a complete list-price scan while keeping job.partial", async () => {
    await renderList(makeResult());
    expect(container.textContent).toContain("monocode");
    expect(container.textContent).toContain("≥ 30%");
    expect(container.textContent).not.toContain("Log scan reached its limit");
    expect(container.textContent).not.toContain("built-in model prices");
  });

  it("shows an incompleteness notice on a truncated populated scan", async () => {
    await renderList(makeResult({ coverage: { truncated: true, pricing: "list-prices" } }));
    expect(container.textContent).toContain(
      "Log scan reached its limit. Usage in this window may be incomplete.",
    );
    expect(container.textContent).toContain("monocode");
    expect(container.textContent).not.toContain("built-in model prices");
  });

  it("qualifies an empty truncated scan instead of claiming no usage in the window", async () => {
    await renderList(
      makeResult({
        accounts: [],
        coverage: { truncated: true, pricing: "list-prices", filesScanned: 200 },
      }),
    );
    expect(container.textContent).toContain(
      "Log scan reached its limit. Usage in this window may be incomplete.",
    );
    expect(container.textContent).toContain("No usage found in the scanned logs");
    expect(container.textContent).not.toContain("No usage in this window");
  });

  it("shows a subtle built-in pricing note when fallback prices weight displayed jobs, and omits it when empty", async () => {
    await renderList(makeResult({ coverage: { pricing: "built-in", truncated: false } }));
    expect(container.textContent).toContain(
      "Weighted using built-in model prices because live list prices were unavailable.",
    );

    await renderList(
      makeResult({
        accounts: [],
        coverage: { pricing: "built-in", truncated: false, filesScanned: 0 },
      }),
    );
    expect(container.textContent).toContain("No usage in this window");
    expect(container.textContent).not.toContain("built-in model prices");
  });

  it("omits the built-in pricing note when every shown account is calibrated by tokens", async () => {
    const base = makeResult({ coverage: { pricing: "built-in", truncated: false } });
    const tokensAccount = {
      ...base.accounts[0]!,
      calibration: { basis: "tokens" as const, percentPerUnit: 0.001, intervals: 2 },
    };
    await renderList({ ...base, accounts: [tokensAccount] });
    expect(container.textContent).toContain("monocode");
    expect(container.textContent).not.toContain("built-in model prices");

    // Showing at least one costUsd-calibrated account restores the note.
    await renderList({
      ...base,
      accounts: [
        tokensAccount,
        {
          ...base.accounts[0]!,
          account: "codex:default",
          calibration: { basis: "costUsd", percentPerUnit: 1, intervals: 2 },
        },
      ],
    });
    expect(container.textContent).toContain(
      "Weighted using built-in model prices because live list prices were unavailable.",
    );
  });
});
