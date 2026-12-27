import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");
const ui = (file: string) => read("src", "features", "settings", "ui", file);

// #1014: the running activity window has one owner for its height.
it("keeps one height rule for the live activity window", () => {
  const index = read("src", "styles", "index.css");
  const controls = read("src", "features", "sessions", "ui", "chat-controls.css");
  expect(controls).not.toContain("zen-phase-summary");
  expect(index.match(/\.zen-phase-body > \.zen-phase-live \{\s*max-height:/g)).toHaveLength(1);
});

// #1020: provider account stores are never serialised on render.
it("subscribes to provider accounts through the raw storage revision", () => {
  for (const file of ["ProviderAccountsSettings.tsx", "ProviderSettings.tsx"]) {
    const source = ui(file);
    expect(source).not.toMatch(/JSON\.stringify\([^)]*providerAccounts/);
    expect(source).toContain("providerAccountsStorageRevision");
  }
});

// #1033: the reveal observer has a deadline, so a missing anchor cannot keep it alive.
it("bounds the Settings reveal observer with a lookup deadline", () => {
  const source = ui("SettingsView.tsx");
  expect(source).toMatch(/REVEAL_LOOKUP_MS = \d+/);
  expect(source).toMatch(/setTimeout\(\(\) => observer\.disconnect\(\), REVEAL_LOOKUP_MS\)/);
});
