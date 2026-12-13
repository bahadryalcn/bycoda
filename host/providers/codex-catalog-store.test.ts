import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { codexWindowDefaults } from "./codex-catalog-store";

it("uses the effective default, never the extended maximum or another model's limit", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-window-"));
  vi.stubEnv("CODEX_HOME", home);
  try {
    const model = { id: "codex:x", nativeId: "x", harness: "codex", name: "X" } as const;
    await writeFile(
      join(home, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "x",
            context_window: 272000,
            max_context_window: 872000,
            effective_context_window_percent: 95,
          },
        ],
      }),
    );
    const [active, other, reported] = await codexWindowDefaults([
      model,
      { ...model, nativeId: "y" },
      { ...model, contextWindow: 600000 },
    ]);
    expect(active.contextWindow).toBe(258400);
    expect(active.settings?.[0].options.at(-1)?.value).toBe("250000");
    expect(other.contextWindow).toBeUndefined();
    expect(reported.contextWindow).toBe(600000);
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});
