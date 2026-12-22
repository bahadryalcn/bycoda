import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ObservedOutputs } from "./observed-outputs";

const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
afterEach(() => vi.useRealTimers());

it("keeps field names and types but no values, separately per connection", () => {
  const outputs = new ObservedOutputs();
  outputs.observe(
    "a",
    "list",
    text([
      { id: 1, owner: { login: "SECRET" } },
      { id: 2, owner: null },
    ]),
  );
  const schema = JSON.stringify(outputs.get("a", "list"));
  expect(schema).toContain("login");
  expect(schema).not.toContain("SECRET");
  expect(outputs.get("b", "list")).toBeUndefined();
  const property = { Status: { select: { name: "Done" } } };
  outputs.observe("a", "pages", text({ results: [{ properties: property }], has_more: true }));
  expect(JSON.stringify(outputs.get("a", "pages"))).toContain('"name":{"type":"string"}');
  outputs.observe("a", "structured", { structuredContent: { total: 3 } });
  expect(outputs.get("a", "structured")).toMatchObject({
    properties: { total: { type: "number" } },
  });
});

it("never turns the keys of a data map or prose into field names", () => {
  const outputs = new ObservedOutputs();
  outputs.observe("a", "scores", text({ total: 1, byUser: { "ada@example.com": 3 } }));
  expect(JSON.stringify(outputs.get("a", "scores"))).not.toContain("ada");
  expect(JSON.stringify(outputs.get("a", "scores"))).toContain("byUser");
  for (const reply of ["plain words", 5, null]) outputs.observe("a", "prose", text(reply));
  expect(outputs.get("a", "prose")).toBeUndefined();
});

it("keeps shapes over a restart without values, connection details or a broken start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "observed-outputs-"));
  try {
    const file = join(dir, "hub", "observed-outputs.json");
    const first = new ObservedOutputs(file);
    first.observe("https://host/?key=TOKEN", "list", text([{ login: "SECRET" }]));
    await vi.waitFor(() => expect(readFileSync(file, "utf8")).toContain("login"), 5_000);
    expect(readFileSync(file, "utf8")).not.toMatch(/TOKEN|SECRET/);
    const second = new ObservedOutputs(file);
    await second.ready();
    expect(second.has("https://host/?key=TOKEN")).toBe(true);
    expect(second.has("other")).toBe(false);
    // The first reply after a restart replaces a loaded shape at once.
    second.observe("https://host/?key=TOKEN", "list", text([{ renamed: 1 }]));
    expect(JSON.stringify(second.get("https://host/?key=TOKEN", "list"))).toContain("renamed");
    writeFileSync(file, "{broken");
    const third = new ObservedOutputs(file);
    await third.ready();
    expect(third.has("https://host/?key=TOKEN")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

it("ignores empty lists and follows a changed reply after a minute", () => {
  vi.useFakeTimers();
  const outputs = new ObservedOutputs();
  outputs.observe("a", "list", text({ data: [] }));
  expect(outputs.get("a", "list")).toBeUndefined();
  outputs.observe("a", "list", text({ data: [{ old: 1 }] }));
  expect(JSON.stringify(outputs.get("a", "list"))).toContain("old");
  vi.advanceTimersByTime(61_000);
  outputs.observe("a", "list", text({ data: [] }));
  expect(JSON.stringify(outputs.get("a", "list"))).toContain("old");
  outputs.observe("a", "list", text({ data: [{ renamed: 1 }] }));
  expect(JSON.stringify(outputs.get("a", "list"))).toContain("renamed");
  expect(JSON.stringify(outputs.get("a", "list"))).not.toContain("old");
});
