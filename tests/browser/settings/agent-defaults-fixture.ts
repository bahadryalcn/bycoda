import {
  HOST_BEHAVIOR_DEFAULTS,
  parseAgentDefaults,
  DEFAULT_AGENT_DEFAULTS,
  type AgentDefaultsRecord,
} from "../../../src/features/tasks/public/agentDefaults";
import type { HostBykitStatus } from "../../../src/features/settings/model/hostBykitStatus";

const STORAGE_KEY = "fixture-host-agent-defaults";
const machine = {
  id: "fixture-agent-defaults-host",
  name: "This computer",
  localHost: true,
  endpoint: "http://127.0.0.1:9998",
  environmentId: "fixture-agent-defaults-host",
};

let bykitFixtureState: HostBykitStatus | null | undefined;

function readBykitFixture(): HostBykitStatus | null {
  if (bykitFixtureState !== undefined) return bykitFixtureState;
  const mode = new URLSearchParams(location.search).get("bykitFixture");
  if (!mode) {
    bykitFixtureState = null;
    return null;
  }
  bykitFixtureState =
    mode === "update" || mode === "updating"
      ? {
          available: true,
          enabled: true,
          source: "managed",
          version: "0.4.6",
          platform: "windows",
          missingTools: ["jq", "sqlite3"],
          latestVersion: "0.4.9",
          updateAvailable: true,
          autoUpdate: false,
          checking: false,
          updating: mode === "updating",
          updateError: null,
          checkedAt: 1_700_000_000_000,
        }
      : {
          available: true,
          enabled: true,
          source: "managed",
          version: "0.4.9",
          platform: "windows",
          missingTools: ["jq", "sqlite3"],
          latestVersion: "0.4.9",
          updateAvailable: false,
          autoUpdate: true,
          checking: false,
          updating: false,
          updateError: null,
          checkedAt: 1_700_000_000_000,
        };
  return bykitFixtureState;
}

function read(): AgentDefaultsRecord {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return parseAgentDefaults(JSON.parse(raw));
  } catch {
    /* Storage unavailable: the fixture Host starts from defaults. */
  }
  return { ...DEFAULT_AGENT_DEFAULTS, version: 1 };
}

/**
 * Synthetic Host that owns the agent defaults (keep awake, auto-continue, resume at reset,
 * streaming mode) for browser fixtures. Persists in localStorage so reloads keep the values,
 * as the real Host would. Returns undefined for commands it does not handle.
 */
export function agentDefaultsFixtureCommand(
  command: string,
  args: Record<string, unknown> | undefined,
): unknown {
  if (command === "local_host_connect") return machine;
  if (command !== "remote_request" || args?.machineId !== machine.id) return undefined;
  if (args.method === "environment.describe")
    return { environmentId: machine.environmentId, capabilities: [HOST_BEHAVIOR_DEFAULTS] };
  if (args.method === "host.settings.get") {
    const bykitStatus = readBykitFixture();
    return bykitStatus ? { agentDefaults: read(), bykitStatus } : { agentDefaults: read() };
  }
  if (args.method === "bykit.update.check") {
    const bykitStatus = readBykitFixture();
    return bykitStatus ? { bykitStatus } : {};
  }
  if (args.method === "bykit.update.install") {
    const current = readBykitFixture();
    if (!current) return {};
    bykitFixtureState = {
      ...current,
      version: current.latestVersion ?? current.version,
      updateAvailable: false,
      updateError: null,
    };
    return { bykitStatus: bykitFixtureState };
  }
  if (args.method === "host.settings.save") {
    const params = (args.params ?? {}) as Record<string, unknown>;
    const bykitStatus = readBykitFixture();
    if (typeof params.bykitAutoUpdate === "boolean" && bykitStatus) {
      bykitFixtureState = { ...bykitStatus, autoUpdate: params.bykitAutoUpdate };
      return { agentDefaults: read(), bykitStatus: bykitFixtureState };
    }
    const settings = params.settings as Record<string, unknown>;
    const current = read();
    const patch = settings.agentDefaults as Record<string, unknown>;
    if (
      settings.expectedAgentDefaultsVersion !== undefined &&
      settings.expectedAgentDefaultsVersion !== current.version &&
      !settings.migrateAgentDefaults
    )
      throw new Error("Fixture agent defaults changed");
    const next = parseAgentDefaults({ ...patch, version: current.version + 1 }, current);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return { agentDefaults: next };
  }
  return undefined;
}
