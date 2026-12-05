import { describe, expect, it } from "vitest";
import { fetchAntigravityLimits, parseAntigravityUsage } from "./limits-antigravity";

describe("parseAntigravityUsage", () => {
  const now = Date.parse("2026-12-06T00:00:00Z");

  it("maps Gemini group buckets to overall session and weekly windows and preserves partner groups", () => {
    const parsed = parseAntigravityUsage(
      {
        command: {
          data: {
            groups: [
              {
                id: "gemini",
                name: "Gemini Models",
                buckets: [
                  {
                    id: "5h",
                    remaining_fraction: 0.8,
                    reset_time: "2026-12-06T03:00:00Z",
                  },
                  {
                    id: "weekly",
                    remaining_fraction: 0.55,
                    reset_time: "2026-12-10T00:00:00Z",
                  },
                ],
              },
              {
                id: "partner",
                name: "Claude and GPT models",
                buckets: [
                  {
                    id: "5h",
                    remaining_fraction: 0.4,
                    reset_in_seconds: 7200,
                  },
                ],
              },
            ],
          },
        },
      },
      now,
    );

    expect(parsed.resetCredits).toBeNull();
    expect(parsed.windows).toEqual([
      {
        key: "session",
        kind: "session",
        model: null,
        window: {
          usedPercent: expect.closeTo(20, 5),
          windowMinutes: 300,
          resetsAt: Date.parse("2026-12-06T03:00:00Z"),
        },
      },
      {
        key: "weekly",
        kind: "weekly",
        model: null,
        window: {
          usedPercent: expect.closeTo(45, 5),
          windowMinutes: 10_080,
          resetsAt: Date.parse("2026-12-10T00:00:00Z"),
        },
      },
      {
        key: "session:claude_and_gpt_models",
        kind: "session",
        model: "Claude and GPT models",
        window: {
          usedPercent: expect.closeTo(60, 5),
          windowMinutes: 300,
          resetsAt: now + 7_200_000,
        },
      },
    ]);
  });

  it("keeps the most constrained bucket when multiple buckets share a window kind", () => {
    const parsed = parseAntigravityUsage(
      {
        groups: [
          {
            name: "Gemini",
            buckets: [
              { id: "gemini_flash_5h", remaining_fraction: 0.9, reset_in_seconds: 3600 },
              { id: "gemini_pro_5h", remaining_fraction: 0.25, reset_in_seconds: 1800 },
            ],
          },
        ],
      },
      now,
    );

    expect(parsed.windows).toHaveLength(1);
    expect(parsed.windows[0]).toMatchObject({
      key: "session",
      kind: "session",
      model: null,
      window: { usedPercent: 75, windowMinutes: 300, resetsAt: now + 1_800_000 },
    });
  });

  it("infers window kind from reset duration when bucket id has no window hint", () => {
    const parsed = parseAntigravityUsage(
      {
        buckets: [
          { id: "pool_a", remaining_fraction: 0.7, reset_in_seconds: 10_800 },
          { id: "pool_b", remaining_fraction: 0.5, reset_in_seconds: 4 * 86_400 },
        ],
      },
      now,
    );

    expect(parsed.windows.map((w) => [w.key, Math.round(w.window.usedPercent)])).toEqual([
      ["session", 30],
      ["weekly", 50],
    ]);
  });
});

describe("fetchAntigravityLimits", () => {
  it("returns cliMissing when the binary cannot be resolved", async () => {
    const result = await fetchAntigravityLimits(async () => {
      throw new Error("not found");
    });
    expect(result).toEqual({
      status: "unavailable",
      error: "Antigravity CLI not found",
      reason: "cliMissing",
    });
  });

  it("returns unavailable for standalone non-agy binaries", async () => {
    const result = await fetchAntigravityLimits(async () => ({ path: "/usr/bin/antigravity-acp" }));
    expect(result).toEqual({
      status: "unavailable",
      error: "Antigravity usage requires the agy CLI",
    });
  });

  it("returns signedOut when agy reports the user is not signed in", async () => {
    const result = await fetchAntigravityLimits(
      async () => ({ path: "C:\\Users\\test\\agy.exe" }),
      async () => {
        throw Object.assign(new Error("exit 1"), {
          stderr: "Error: Please sign in to view account usage. Launch the CLI without arguments.",
        });
      },
    );
    expect(result).toEqual({
      status: "unavailable",
      error: "Antigravity not signed in",
      reason: "signedOut",
    });
  });

  it("returns parsed windows on valid JSON output", async () => {
    const now = Date.parse("2026-12-06T00:00:00Z");
    const result = await fetchAntigravityLimits(
      async () => ({ path: "/usr/local/bin/agy" }),
      async () => ({
        stdout: JSON.stringify({
          command: {
            data: {
              groups: [
                {
                  name: "Gemini Models",
                  buckets: [{ id: "5h", remaining_fraction: 0.65, reset_in_seconds: 5400 }],
                },
              ],
            },
          },
        }),
        stderr: "",
      }),
      () => now,
    );
    expect(result).toEqual({
      status: "ok",
      limits: {
        resetCredits: null,
        windows: [
          {
            key: "session",
            kind: "session",
            model: null,
            window: {
              usedPercent: expect.closeTo(35, 5),
              windowMinutes: 300,
              resetsAt: now + 5_400_000,
            },
          },
        ],
      },
    });
  });
});
