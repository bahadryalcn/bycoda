import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportHostContractManifest } from "./index";
import { AUTOMATION_NO_ELIGIBLE_MODEL_REASON, POST_AUTOMATION_EVENTS } from "./automations";
import { WORKFLOW_DETAIL_KEYS } from "./epics";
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
  ...["Check", "Open", "Read", "Write", "Close"].map((operation) => ({
    method: "devServers.bridge" + operation,
    reason: "Retired desktop-only stream RPC. Installed phones use the v1 WebSocket tunnel.",
  })),
  {
    method: "models.list",
    reason:
      "Adds optional AgentModel.fastVariant to CatalogModelSchema; no Host discovery adapter emits fastVariant on models.list, so installed clients receive the same wire payload.",
  },
  {
    method: "decisionModels.sources.list",
    reason:
      "Adds optional managedInstall only when the caller explicitly sends includeManaged: true (gated on decisionModels.ownership.v1); older clients send {} and receive the frozen shape.",
  },
  ...["claim", "renew"].map((operation) => ({
    method: "devices.control." + operation,
    reason:
      "Adds optional leaseTtlMs. Installed phones only view devices and never call this method; installed desktops receive it through native remote_request without a strict result parse.",
  })),
  {
    method: "desktop.request",
    reason:
      "Adds optional windows[].transientFor. The WebSocket transport removes it for mobile clients with the other window fields (host/transport/ws/server.test.ts).",
  },
  {
    method: "assistant.request",
    reason:
      "Adds optional work, sent only for the new ops threads.steer and threads.stop and for a threads.send that carries the new context. Installed clients send neither and receive the frozen shape (host/assistant/management/assistant-management-turn-service.test.ts).",
  },
  {
    method: "voice.realtime.next",
    reason:
      "Adds the work and left_alone events, sent only to a phone that starts the call with workEvents. Installed phones never send it and receive the frozen events (host/voice/voice-relay-work.test.ts).",
  },
];

type Manifest = {
  methods: Record<string, { result: unknown }>;
  schemas: Record<string, unknown>;
};

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Legacy mobile peers never receive work files. The Host strips them after result
// validation, before bulk encoding (host/transport/ws/server.test.ts). Compare that
// shape too, removing only the exact work-file schema. Required keys stay frozen.
const workFilesHash = "52028e609e5dcbdc0ecf700629e5626c3c455f8f5e27fa896ed9e3947f9c476c";

function matchesLegacyWorkResult(method: string, result: unknown, hash: string) {
  if (!/^(tasks|automations|epics|stewards|crews)\./.test(method)) return false;
  const legacy = JSON.stringify(result, (key, value: unknown) =>
    key === "attachments" && sha256(value) === workFilesHash ? undefined : value,
  );
  return createHash("sha256").update(legacy).digest("hex") === hash;
}

// The WebSocket adapter strips desktop-only provider, window-geometry and screenshot-scope fields
// for mobile before bulk encoding.
const MOBILE_STRIPPED_DESKTOP_FIELDS = new Set([
  "providerOrder",
  "providers",
  "byPilot",
  "minimized",
  "maximized",
  "foreground",
  "bounds",
  "scope",
  "monitor",
  "ocr",
  "apps",
  "files",
  "fileSearch",
  "virtualDesktopId",
  "monitors",
  "system",
  "waitResult",
  "elapsedMs",
]);
function matchesMobileDesktopResult(method: string, result: unknown, hash: string) {
  if (method !== "desktop.request") return false;
  const legacy = JSON.stringify(result, (key, value: unknown) =>
    MOBILE_STRIPPED_DESKTOP_FIELDS.has(key) ? undefined : value,
  );
  return createHash("sha256").update(legacy).digest("hex") === hash;
}

// The mobile routing projection omits only the desktop prompt suggestion role.
function matchesMobileRoutingResult(method: string, result: unknown, hash: string) {
  if (method !== "modelRouting.get" && method !== "modelRouting.save") return false;
  const legacy = JSON.stringify(result, (key, value: unknown) =>
    key === "enum" && Array.isArray(value) && value.includes("text.title")
      ? value.filter((role) => role !== "text.promptSuggestion")
      : value,
  );
  return createHash("sha256").update(legacy).digest("hex") === hash;
}

// Phones that do not announce `postEvents` never receive an automation that runs on one of them
// (host/transport/ws/server.test.ts), so for them the enum still ends where it did.
function matchesAutomationsWithoutPostEvents(method: string, result: unknown, hash: string) {
  if (method !== "automations.list" && method !== "automations.save") return false;
  const added = new Set<unknown>(POST_AUTOMATION_EVENTS);
  const legacy = JSON.parse(
    JSON.stringify(result, (key, value: unknown) =>
      key === "enum" && Array.isArray(value) ? value.filter((event) => !added.has(event)) : value,
    ),
  ) as unknown;
  return sha256(legacy) === hash || matchesLegacyWorkResult(method, legacy, hash);
}

// Installed mobile builds never receive `state: "unknown"`: WS omits unknown entries from
// `terminals.list`, rejects `terminals.read` for them, and `terminals.create` rejects on ambiguous launch.
function matchesLegacyTerminalState(method: string, result: unknown, hash: string) {
  if (method !== "terminals.list" && method !== "terminals.read" && method !== "terminals.create")
    return false;
  const legacy = JSON.parse(
    JSON.stringify(result, (key, value: unknown) =>
      key === "enum" &&
      Array.isArray(value) &&
      value.length === 3 &&
      value.includes("running") &&
      value.includes("exited") &&
      value.includes("unknown")
        ? value.filter((state) => state !== "unknown")
        : value,
    ),
  ) as unknown;
  return sha256(legacy) === hash;
}

// Phones that do not announce `crewMessageTruncation` never receive `truncated` or
// `previewTruncated` on `CrewMessage` (host/transport/ws/server.test.ts).
const CREW_MESSAGE_METHODS = new Set([
  "crews.finish",
  "crews.get",
  "crews.list",
  "crews.pause",
  "crews.request",
  "crews.resolve",
  "crews.resume",
  "crews.start",
  "crews.stop",
]);
function matchesCrewsWithoutMessageTruncation(method: string, result: unknown, hash: string) {
  if (!CREW_MESSAGE_METHODS.has(method)) return false;
  const legacy = JSON.parse(
    JSON.stringify(result, (key, value: unknown) => {
      if (
        (key === "truncated" || key === "previewTruncated") &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === 1 &&
        (value as { type?: unknown }).type === "boolean"
      ) {
        return undefined;
      }
      return value;
    }),
  ) as unknown;
  return sha256(legacy) === hash || matchesLegacyWorkResult(method, legacy, hash);
}

// Phones that do not announce `automationNoEligibleModelReason` never receive
// `reason: "no_eligible_model"`: WS omits `reason` and supplies a readable `error`
// (host/transport/ws/server.test.ts).
function matchesAutomationsWithoutNoEligibleModelReason(
  method: string,
  result: unknown,
  hash: string,
) {
  if (
    method !== "automations.decide" &&
    method !== "automations.runNow" &&
    method !== "automations.runs"
  )
    return false;
  const legacy = JSON.parse(
    JSON.stringify(result, (key, value: unknown) =>
      key === "enum" && Array.isArray(value) && value.includes(AUTOMATION_NO_ELIGIBLE_MODEL_REASON)
        ? value.filter((reason) => reason !== AUTOMATION_NO_ELIGIBLE_MODEL_REASON)
        : value,
    ),
  ) as unknown;
  return sha256(legacy) === hash || matchesLegacyWorkResult(method, legacy, hash);
}

// Phones that do not announce `workflowDetails` never receive these keys on epics and sprints
// (host/transport/ws/server.test.ts).
function matchesWithoutWorkflowDetails(method: string, result: unknown, hash: string) {
  if (!/^(epics|sprints)\./.test(method)) return false;
  const legacy = JSON.parse(
    JSON.stringify(result, (key, value: unknown) =>
      (WORKFLOW_DETAIL_KEYS as readonly string[]).includes(key) ? undefined : value,
    ),
  ) as unknown;
  return sha256(legacy) === hash || matchesLegacyWorkResult(method, legacy, hash);
}

function drift() {
  const manifest = exportHostContractManifest() as Manifest;
  const changed: string[] = [];
  for (const [method, hash] of Object.entries(released.results)) {
    const current = manifest.methods[method];
    if (!current) changed.push(`${method}: removed`);
    else if (
      sha256(current.result) !== hash &&
      !matchesMobileDesktopResult(method, current.result, hash) &&
      !matchesMobileRoutingResult(method, current.result, hash) &&
      !matchesLegacyWorkResult(method, current.result, hash) &&
      !matchesAutomationsWithoutPostEvents(method, current.result, hash) &&
      !matchesCrewsWithoutMessageTruncation(method, current.result, hash) &&
      !matchesAutomationsWithoutNoEligibleModelReason(method, current.result, hash) &&
      !matchesWithoutWorkflowDetails(method, current.result, hash) &&
      !matchesLegacyTerminalState(method, current.result, hash)
    )
      changed.push(`${method}: result changed`);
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
