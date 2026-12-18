import { describe, expect, it } from "vitest";
import { ACCOUNT_API } from "./api.ts";
import { createAccountClient } from "./client.ts";
import { AccountApiError } from "./errors.ts";
import { createMockAccountServer } from "./mock/index.ts";
import {
  AnonymousUsage,
  AnonymousUsageProvider,
  UsageProviderId,
  UserUsageDaysUpload,
  UserUsageProviderDay,
} from "./models.ts";
import { CONTRACT_VERSION } from "./version.ts";

const INSTALL_ID = "3f2b8a52-9b0e-4d57-8a43-6d3c1f6b7a10";

const registration = {
  name: "Work laptop",
  platform: "macos",
  osVersion: "macOS 15",
  appVersion: "1.2.3",
  channel: "stable",
  kind: "desktop",
} as const;

describe("AnonymousUsage (0.13.0)", () => {
  it("accepts payloads without providers for older clients and with providers for 0.13.0+", () => {
    const legacy = {
      installId: INSTALL_ID,
      days: [
        {
          date: "2026-11-07",
          tokens: 1_500,
          estimatedUsdMicros: 420,
          pricedTurns: 2,
          unpricedTurns: 0,
        },
      ],
    };
    expect(AnonymousUsage.safeParse(legacy).success).toBe(true);

    const withProviders = {
      installId: INSTALL_ID,
      days: [
        {
          date: "2026-11-07",
          tokens: 1_500,
          estimatedUsdMicros: 420,
          pricedTurns: 2,
          unpricedTurns: 1,
          providers: [
            {
              provider: "codex",
              tokens: 1_000,
              estimatedUsdMicros: 420,
              pricedTurns: 2,
              unpricedTurns: 0,
            },
            {
              provider: "claude_code",
              tokens: 500,
              estimatedUsdMicros: 0,
              pricedTurns: 0,
              unpricedTurns: 1,
            },
          ],
        },
      ],
    };
    expect(AnonymousUsage.safeParse(withProviders).success).toBe(true);
  });

  it("rejects duplicate providers, invalid provider ids, invariant violations and extra fields", () => {
    expect(UsageProviderId.safeParse("codex").success).toBe(true);
    expect(UsageProviderId.safeParse("openai.gpt-5_mini").success).toBe(true);
    expect(UsageProviderId.safeParse("Codex").success).toBe(false);
    expect(UsageProviderId.safeParse("-codex").success).toBe(false);
    expect(UsageProviderId.safeParse("has space").success).toBe(false);

    expect(
      AnonymousUsageProvider.safeParse({
        provider: "codex",
        tokens: 100,
        estimatedUsdMicros: 50,
        pricedTurns: 0,
        unpricedTurns: 1,
      }).success,
    ).toBe(false);

    expect(
      AnonymousUsageProvider.safeParse({
        provider: "codex",
        tokens: 100,
        estimatedUsdMicros: 0,
        pricedTurns: 0,
        unpricedTurns: 0,
      }).success,
    ).toBe(false);

    expect(
      AnonymousUsage.safeParse({
        installId: INSTALL_ID,
        days: [
          {
            date: "2026-11-07",
            tokens: 200,
            estimatedUsdMicros: 0,
            pricedTurns: 0,
            unpricedTurns: 2,
            providers: [
              {
                provider: "codex",
                tokens: 100,
                estimatedUsdMicros: 0,
                pricedTurns: 0,
                unpricedTurns: 1,
              },
              {
                provider: "codex",
                tokens: 100,
                estimatedUsdMicros: 0,
                pricedTurns: 0,
                unpricedTurns: 1,
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      AnonymousUsage.safeParse({
        installId: INSTALL_ID,
        days: [
          {
            date: "2026-11-07",
            tokens: 100,
            estimatedUsdMicros: 0,
            pricedTurns: 0,
            unpricedTurns: 1,
            providers: [
              {
                provider: "codex",
                tokens: 100,
                estimatedUsdMicros: 0,
                pricedTurns: 0,
                unpricedTurns: 1,
                project: "secret",
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("UserUsageDaysUpload (0.13.0)", () => {
  const validDay = {
    date: "2026-11-07",
    deviceId: "dev_1",
    provider: "codex",
    model: "gpt-5",
    tokens: 250,
    inputTokens: 150,
    outputTokens: 60,
    cacheReadTokens: 40,
    cacheWriteTokens: 0,
    estimatedUsdMicros: 130,
    pricedTurns: 1,
    unpricedTurns: 0,
    durationMs: 1200,
  };

  const validHour = {
    date: "2026-11-07",
    deviceId: "dev_1",
    hour: 14,
    provider: "codex",
    tokens: 250,
    estimatedUsdMicros: 130,
    turns: 1,
  };

  it("validates daily and hourly rollups and rejects privacy leaks or invalid bounds", () => {
    expect(CONTRACT_VERSION).toBe("0.13.0");
    expect(ACCOUNT_API.uploadUsageDays.auth).toBe("user");
    expect(ACCOUNT_API.uploadUsageDays.method).toBe("PUT");
    expect(ACCOUNT_API.uploadUsageDays.path).toBe("/v1/usage/days");

    expect(UserUsageDaysUpload.safeParse({ days: [validDay], hours: [validHour] }).success).toBe(
      true,
    );
    expect(UserUsageDaysUpload.safeParse({ days: [validDay] }).success).toBe(true);
    expect(UserUsageDaysUpload.safeParse({ days: [] }).success).toBe(false);

    // Optional fields omitted remain valid.
    const { model: _m, durationMs: _d, ...minimalDay } = validDay;
    expect(UserUsageProviderDay.safeParse(minimalDay).success).toBe(true);

    // Refinement checks.
    expect(
      UserUsageProviderDay.safeParse({
        ...validDay,
        pricedTurns: 0,
        unpricedTurns: 1,
        estimatedUsdMicros: 10,
      }).success,
    ).toBe(false);
    expect(
      UserUsageProviderDay.safeParse({
        ...validDay,
        pricedTurns: 0,
        unpricedTurns: 0,
        estimatedUsdMicros: 0,
      }).success,
    ).toBe(false);
    expect(
      UserUsageProviderDay.safeParse({
        ...validDay,
        pricedTurns: 30_000,
        unpricedTurns: 20_001,
      }).success,
    ).toBe(false);

    // Hour bounds.
    expect(
      UserUsageDaysUpload.safeParse({ days: [validDay], hours: [{ ...validHour, hour: 24 }] })
        .success,
    ).toBe(false);
    expect(
      UserUsageDaysUpload.safeParse({ days: [validDay], hours: [{ ...validHour, turns: 0 }] })
        .success,
    ).toBe(false);

    // Strict privacy checks reject extra fields at every level.
    expect(
      UserUsageDaysUpload.safeParse({
        days: [{ ...validDay, prompt: "hello" }],
      }).success,
    ).toBe(false);
    expect(
      UserUsageDaysUpload.safeParse({
        days: [validDay],
        hours: [{ ...validHour, sessionId: "s1" }],
      }).success,
    ).toBe(false);
    expect(
      UserUsageDaysUpload.safeParse({
        days: [validDay],
        project: "secret",
      }).success,
    ).toBe(false);
  });

  it("uploads usage days and hours to the mock server and updates data summary", async () => {
    const server = createMockAccountServer({ now: () => new Date("2026-11-08T12:00:00.000Z") });
    const client = createAccountClient({
      baseUrl: "https://api.example.test",
      getAccessToken: () => "mock-token",
      fetch: server.fetch,
    });
    const device = await client.registerDevice({ body: registration });

    const result = await client.uploadUsageDays({
      body: {
        days: [{ ...validDay, deviceId: device.id }],
        hours: [{ ...validHour, deviceId: device.id }],
      },
    });
    expect(result).toEqual({ acceptedDays: 1, acceptedHours: 1 });
    expect(server.state.usageDays.size).toBe(1);
    expect(server.state.usageHours.size).toBe(1);

    // Idempotent overwrite on retry for the same key.
    await client.uploadUsageDays({
      body: {
        days: [{ ...validDay, deviceId: device.id, tokens: 300 }],
        hours: [{ ...validHour, deviceId: device.id, tokens: 300 }],
      },
    });
    expect(server.state.usageDays.size).toBe(1);
    expect(server.state.usageHours.size).toBe(1);

    const summary = await client.getDataSummary();
    expect(summary.usage).toEqual({ days: 1, providers: 1, lastDate: "2026-11-07" });

    // Unknown device is rejected with not_found.
    await expect(
      client.uploadUsageDays({
        body: { days: [{ ...validDay, deviceId: "ghost_device" }] },
      }),
    ).rejects.toMatchObject({ code: "not_found" } satisfies Partial<AccountApiError>);
  });
});
