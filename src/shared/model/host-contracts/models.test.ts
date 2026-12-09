import { expect, it } from "vitest";
import type { AgentModel, ModelSetting, ModelSettingChoice } from "../agentModel";
import {
  CatalogModelSchema,
  CatalogModelSettingChoiceSchema,
  CatalogModelSettingSchema,
  ModelsListResultSchema,
} from "./models";
import { exportWireSchema, getHostRpcMethod, parseHostRpcParams } from "./index";

it("preserves the60s catalog budget and portable closed model/settings/account shape", () => {
  expect(getHostRpcMethod("models.list")).toMatchObject({
    kind: "query",
    responseTimeoutMs: 60000,
    requiredCapability: "transport.ws.models.v1",
  });
  expect(exportWireSchema(ModelsListResultSchema)).toBeTruthy();
  const catalog = {
    models: {
      codex: [
        {
          id: "x",
          name: "Türkçe 😀",
          settings: [
            {
              id: "reasoning",
              label: "Ayar",
              kind: "toggle",
              value: "yes",
              options: [{ value: "yes", label: "Evet" }],
            },
          ],
          contextWindow: 1.5,
        },
      ],
    },
    errors: {},
    accounts: { codex: [{ id: "default", label: "Host default" }] },
  };
  expect(ModelsListResultSchema.parse(catalog)).toEqual(catalog);
  expect(
    ModelsListResultSchema.safeParse({
      ...catalog,
      models: { codex: [{ ...catalog.models.codex[0], contextWindow: Infinity }] },
    }).success,
  ).toBe(false);
  expect(
    ModelsListResultSchema.safeParse({
      ...catalog,
      accounts: { codex: [{ id: "secret", label: "x", token: "forged" }] },
    }).success,
  ).toBe(false);
  expect(() => parseHostRpcParams("models.list", { progressive: "true" })).toThrow();
});

it("carries per-provider unavailable access modes and rejects unknown modes", () => {
  const catalog = {
    models: {},
    errors: {},
    runtimeModeLimits: { antigravity: { supervised: "Headless agy cannot ask." } },
  };
  expect(ModelsListResultSchema.parse(catalog)).toEqual(catalog);
  expect(
    ModelsListResultSchema.safeParse({
      ...catalog,
      runtimeModeLimits: { antigravity: { yolo: "x" } },
    }).success,
  ).toBe(false);
});

it("aligns CatalogModelSchema with AgentModel including optional fastVariant", () => {
  const agentModelKeys: Record<keyof AgentModel, true> = {
    id: true,
    harness: true,
    name: true,
    nativeId: true,
    aliasTarget: true,
    provider: true,
    settings: true,
    fastVariant: true,
    contextWindow: true,
    free: true,
  };
  const settingKeys: Record<keyof ModelSetting, true> = {
    id: true,
    label: true,
    kind: true,
    value: true,
    options: true,
    description: true,
  };
  const choiceKeys: Record<keyof ModelSettingChoice, true> = {
    value: true,
    label: true,
  };
  expect(Object.keys(CatalogModelSchema.shape).sort()).toEqual(Object.keys(agentModelKeys).sort());
  expect(Object.keys(CatalogModelSettingSchema.shape).sort()).toEqual(
    Object.keys(settingKeys).sort(),
  );
  expect(Object.keys(CatalogModelSettingChoiceSchema.shape).sort()).toEqual(
    Object.keys(choiceKeys).sort(),
  );
  const withFastVariant = {
    models: {
      grok: [
        {
          id: "grok:grok-4",
          harness: "grok",
          name: "Grok 4",
          nativeId: "grok-4",
          fastVariant: { id: "grok:grok-4-fast", nativeId: "grok-4-fast" },
        },
      ],
    },
    errors: {},
  };
  expect(ModelsListResultSchema.parse(withFastVariant)).toEqual(withFastVariant);
  expect(
    ModelsListResultSchema.safeParse({
      ...withFastVariant,
      models: {
        grok: [
          {
            ...withFastVariant.models.grok[0],
            fastVariant: { id: "grok:grok-4-fast", nativeId: "grok-4-fast", extra: true },
          },
        ],
      },
    }).success,
  ).toBe(false);
});
