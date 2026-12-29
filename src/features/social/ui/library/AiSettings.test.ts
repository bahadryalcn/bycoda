// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withQueryClient } from "../../../../../tests/browser/support/queryTest";
import type { SocialAccount, SocialPolicies } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { AiSettings, aiOverridesSummary } from "./AiSettings";

const mocks = vi.hoisted(() => ({
  openDecisionSettings: vi.fn(),
  firstRunGet: vi.fn(async () => ({ dismissed: true })),
  firstRunSet: vi.fn(async () => ({})),
  sourcesList: vi.fn(async () => ({ sources: [] })),
  recommend: vi.fn(async () => ({ tier: "small" })),
  pickers: [] as {
    harness: string;
    model: string;
    inheritChoice?: { label: string; selected: boolean; onSelect: () => void };
    onChange: (harness: string, model: string, accountId?: string) => void;
    onSettingsChange?: (settings: Record<string, string>) => void;
  }[],
}));

vi.mock("../../../decision-models", () => ({
  decisionModelsClient: () => ({
    firstRun: { get: mocks.firstRunGet, set: mocks.firstRunSet },
    sources: { list: mocks.sourcesList },
    local: { recommend: mocks.recommend },
  }),
  DecisionModelsFirstRunCard: (props: { onDismiss(): void; onOpenSettings(): void }) =>
    createElement(
      "section",
      { "data-testid": "decision-card" },
      createElement("button", { onClick: props.onDismiss }, "Not now"),
      createElement("button", { onClick: props.onOpenSettings }, "Set up"),
    ),
  openDecisionModelsSettings: () => mocks.openDecisionSettings(),
}));

vi.mock("../../../sessions/public/ModelPicker", () => ({
  ModelPicker: (props: (typeof mocks.pickers)[number]) => {
    mocks.pickers.push(props);
    return createElement(
      "div",
      { "data-testid": "model-picker" },
      props.inheritChoice?.label ?? props.model,
    );
  },
}));

vi.mock("../../../sessions/public/ModelLabel", () => ({
  ModelLabel: ({ model }: { model: string }) => createElement("span", null, model),
}));

const Component = withQueryClient(AiSettings);
let element: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.openDecisionSettings.mockReset();
  mocks.firstRunGet.mockResolvedValue({ dismissed: true });
  mocks.firstRunSet.mockResolvedValue({});
  mocks.sourcesList.mockResolvedValue({ sources: [] });
  mocks.pickers.length = 0;
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});

afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let round = 0; round < 3; round += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

const policies: SocialPolicies = {
  global: {
    agent: { provider: "claude", model: "m-global" },
    maxContentCharacters: 280,
  },
  platforms: {
    youtube: {
      agent: { provider: "codex", model: "m-yt" },
      maxCommentCharacters: 90,
    },
  },
};

it("summarizes overrides so the closed disclosure exposes current state", () => {
  expect(aiOverridesSummary({ global: {}, platforms: {} })).toBe("Default");
  expect(aiOverridesSummary(policies)).toBe("1 platform customized · Post 280");
});

it("saves global model, platform override and text limits through the reviewed policy write", async () => {
  const request = vi.fn(async () => policies);
  const onChanged = vi.fn();
  await act(async () =>
    root.render(
      createElement(Component, {
        client: { request } as unknown as SocialClient,
        machineId: "m1",
        policies,
        accounts: [{ id: "a1", platform: "x" } as SocialAccount],
        onChanged,
      }),
    ),
  );
  await flush();

  expect(element.textContent).toContain("1 platform customized · Post 280");
  // Save global model
  await act(async () => mocks.pickers[0]?.onChange("codex", "m-next"));
  expect(request).toHaveBeenCalledWith(
    "policy.saveReviewed",
    expect.objectContaining({
      confirm: "UPDATE_SOCIAL_POLICY",
      policies: {
        ...policies,
        global: { ...policies.global, agent: { provider: "codex", model: "m-next" } },
      },
    }),
  );

  // Open overrides & limits disclosure; Save limits starts disabled while clean
  await act(async () => element.querySelector("summary")?.click());
  const saveButton = [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === "Save limits",
  )!;
  expect(saveButton.disabled).toBe(true);

  const inputs = element.querySelectorAll<HTMLInputElement>('input[type="number"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      inputs[1]!,
      "140",
    );
    inputs[1]!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(saveButton.disabled).toBe(false);
  await act(async () => saveButton.click());
  expect(request).toHaveBeenLastCalledWith(
    "policy.saveReviewed",
    expect.objectContaining({
      policies: {
        ...policies,
        global: { ...policies.global, maxCommentCharacters: 140 },
      },
    }),
  );
});

it("leaves the model out when only a provider was chosen", async () => {
  const request = vi.fn(async () => policies);
  await act(async () =>
    root.render(
      createElement(Component, {
        client: { request } as unknown as SocialClient,
        policies: { global: {}, platforms: {} },
        onChanged: vi.fn(),
      }),
    ),
  );
  await flush();
  await act(async () => mocks.pickers[0]?.onChange("codex", ""));
  expect(request).toHaveBeenCalledWith(
    "policy.saveReviewed",
    expect.objectContaining({
      policies: { global: { agent: { provider: "codex" } }, platforms: {} },
    }),
  );
});

it("shows the decision model card when unconfigured and undismissed and opens settings on Configure", async () => {
  mocks.firstRunGet.mockResolvedValue({ dismissed: false });
  await act(async () =>
    root.render(
      createElement(Component, {
        client: { request: vi.fn() } as unknown as SocialClient,
        machineId: "m1",
        policies: { global: {}, platforms: {} },
        onChanged: vi.fn(),
      }),
    ),
  );
  await flush();
  expect(element.querySelector('[data-testid="decision-card"]')).not.toBeNull();
  const configure = [...element.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.textContent?.trim() === "Configure",
  )!;
  await act(async () => configure.click());
  expect(mocks.openDecisionSettings).toHaveBeenCalledTimes(1);
});

it("locks edits while the Host is offline", async () => {
  await act(async () =>
    root.render(
      createElement(Component, {
        client: { request: vi.fn() } as unknown as SocialClient,
        policies,
        hostOnline: false,
        onChanged: vi.fn(),
      }),
    ),
  );
  await flush();
  await act(async () => element.querySelector("summary")?.click());
  const inputs = [...element.querySelectorAll<HTMLInputElement>('input[type="number"]')];
  expect(inputs.every((input) => input.disabled)).toBe(true);
});
