import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportHostContractManifest } from "./index";
import released from "./generated/released-results.json";

/**
 * Installed mobile builds parse every typed result with the schema of the desktop revision
 * they are pinned to, and those schemas are strict: one new key or enum value makes the whole
 * result unreadable. New data belongs in a new capability-gated method or in open JSON.
 *
 * An intended change to a frozen result or schema needs an entry here whose reason states why
 * installed clients still parse it. `method` is a method name or a frozen schema name.
 * Refresh the frozen file only when a mobile build with a new parent revision ships:
 * `node scripts/checks/check-host-contracts.mjs --freeze-released <revision>`.
 */
const approved: { method: string; reason: string }[] = [
  {
    method: "models.list",
    reason:
      "Adds optional AgentModel.fastVariant to CatalogModelSchema; no Host discovery adapter emits fastVariant on models.list, so installed clients receive the same wire payload.",
  },
];

type Manifest = {
  methods: Record<string, { result: unknown }>;
  schemas: Record<string, unknown>;
};

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function drift() {
  const manifest = exportHostContractManifest() as Manifest;
  const changed: string[] = [];
  for (const [method, hash] of Object.entries(released.results)) {
    const current = manifest.methods[method];
    if (!current) changed.push(`${method}: removed`);
    else if (sha256(current.result) !== hash) changed.push(`${method}: result changed`);
  }
  for (const [name, hash] of Object.entries(released.schemas)) {
    const current = manifest.schemas[name];
    if (current === undefined) changed.push(`${name}: schema removed`);
    else if (sha256(current) !== hash) changed.push(`${name}: schema changed`);
  }
  return changed;
}

describe("released wire compatibility", () => {
  it("keeps every result and schema installed clients parse strictly", () => {
    const allowed = new Set(approved.map((entry) => entry.method));
    const unapproved = drift().filter((line) => !allowed.has(line.slice(0, line.indexOf(":"))));
    expect(unapproved).toEqual([]);
  });

  it("lists only approvals that are still needed and explained", () => {
    const changed = new Set(drift().map((line) => line.slice(0, line.indexOf(":"))));
    const stale = approved.filter((entry) => !changed.has(entry.method) || !entry.reason.trim());
    expect(stale).toEqual([]);
  });

  it("freezes a real revision with results and the listed schemas", () => {
    expect(released.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(released.results).length).toBeGreaterThan(0);
    expect(Object.keys(released.schemas).sort()).toEqual(
      [
        "bulkDescriptor",
        "bulkResult",
        "commandReceipt",
        "response",
        "sessionSummary",
        "sessionSyncResponse",
        "sessionView",
        "subscriptionEvent",
      ].sort(),
    );
  });
});
