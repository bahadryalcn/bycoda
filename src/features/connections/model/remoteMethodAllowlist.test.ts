import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { getHostRpcMethod } from "../../../shared/model/host-contracts";
import { PULL_REQUESTS_RPC } from "../../../shared/model/host-contracts/pull-requests";
import {
  HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD,
  HOST_USAGE_QUOTA_HISTORY_METHOD,
} from "../../../shared/model/host-contracts/usage-quota-history";
import {
  hostServerDispatchSource,
  methodConstants,
  remoteRpcCallLiterals,
  rpcCallLiterals,
  rpcDispatchLiterals,
  tauriInvokeCommands,
} from "../../../../scripts/checks/host-rpc-source-fixture.mjs";

// The desktop's native layer forwards only allowlisted host methods
// (`supported_remote_method` in src-tauri/src/remote/method_catalog.rs) and registers only the
// commands listed in `generate_handler!` (src-tauri/src/lib.rs). A method or command the app
// calls but one of them lacks fails at runtime ("Unsupported remote operation", "Command not
// found"), which unit tests that mock Tauri never see.

const root = join(__dirname, "..", "..", "..", "..");
// This module declares canonical RPC metadata; its method keys are not desktop
// callsites. Exclude only this declaration file, so actual consumers elsewhere
// still reveal missing native forwarding when they start calling a method.
const methodDeclarations = new Set(
  [
    "methods.ts",
    "desktop-status-methods.ts",
    "native-runtime-log-methods.ts",
    // Social native-service inventory moved out of methods.ts (tur 3); keep it excluded like its origin.
    "social-native-methods.ts",
  ].map((name) => join(root, "src", "shared", "model", "host-contracts", name)),
);

function allowlist(): Set<string> {
  const rust = readFileSync(join(root, "src-tauri", "src", "remote", "method_catalog.rs"), "utf8");
  const body = rust.match(/fn supported_remote_method[\s\S]*?matches!\(([\s\S]*?)\n\s*\)/);
  if (!body) throw new Error("supported_remote_method not found");
  return new Set([...body[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]));
}

/** Methods `local_host_only_method` keeps away from every machine but this computer's Host. */
function localOnly(): Set<string> {
  const rust = readFileSync(join(root, "src-tauri", "src", "remote", "method_catalog.rs"), "utf8");
  const body = rust.match(/fn local_host_only_method[\s\S]*?matches!\(([\s\S]*?)\n\s*\)/);
  if (!body) throw new Error("local_host_only_method not found");
  return new Set([...body[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]));
}

/** The commands `generate_handler!` registers, without attributes and comments. */
function nativeHandlers(): Set<string> {
  const rust = readFileSync(join(root, "src-tauri", "src", "lib.rs"), "utf8");
  const start = rust.indexOf("generate_handler![");
  if (start < 0) throw new Error("generate_handler! not found");
  let depth = 0;
  let end = start;
  for (let index = start + "generate_handler!".length; index < rust.length; index++) {
    if (rust[index] === "[") depth++;
    else if (rust[index] === "]" && --depth === 0) {
      end = index;
      break;
    }
  }
  const body = rust
    .slice(start + "generate_handler![".length, end)
    .replace(/\/\/[^\n]*/g, "")
    .replace(/#\[[^\]]*(?:\[[^\]]*\][^\]]*)*\]/g, "");
  return new Set(
    body
      .split(",")
      .map((entry) => entry.trim().split("::").pop()!)
      .filter(Boolean),
  );
}

function hostMethods(): Set<string> {
  const server = hostServerDispatchSource();
  // Compatibility spellings or tool actions in the HTTP source do not add a
  // canonical RPC contract and must never expand the native forwarding list.
  return new Set(rpcDispatchLiterals(server).filter((name) => getHostRpcMethod(name)));
}

// Same spelling as a host method, but not a remote call: a social authorization scope.
const NOT_REMOTE_CALLS = new Set(["inbox.list"]);

// `invokeWorkspace` (src/platform/tauri/fs.ts) hands these two to the machine's `workspace.run`
// for a `remote://` path and calls Tauri only for a local one. Their callers pass remote paths
// only, so no native command of the same name exists or is needed.
const REMOTE_ONLY_COMMANDS = new Set(["read_file_info", "read_file_chunk"]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (methodDeclarations.has(path)) return [];
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("remote method allowlist", () => {
  it("forwards decision source creation and edits while native transport checks credential locality", () => {
    for (const method of ["decisionModels.sources.add", "decisionModels.sources.update"]) {
      expect(allowlist().has(method), method).toBe(true);
      expect(hostMethods().has(method), method).toBe(true);
    }
    const native = readFileSync(join(root, "src-tauri", "src", "remote.rs"), "utf8");
    const start = native.indexOf("fn remote_request_blocking(");
    const keyGuard = native.indexOf("decision_model_key_allowed(", start);
    expect(keyGuard).toBeGreaterThan(start);
    expect(keyGuard).toBeLessThan(native.indexOf("machine_rpc_for_consumer(", start));
  });
  it("distinguishes canonical RPC calls from nested operation and schema data", () => {
    const source = `
      assistantRequest({ op: "notes.delete" });
      z.literal("notes.get");
      const reads = ["notes.get"];
      remoteRequest(machineId, "desktop.request", params);
      invoke("remote_request", { method: "tasks.list", params: {} });
      const descriptor = { method: "desktop.status" };
      switch (input.method) { case "tasks.list": break; }
      switch (request.input.method) { case "tasks.save": break; }
      switch (tool.action) { case "desktop.status": break; }
    `;
    expect(rpcCallLiterals(source).sort()).toEqual(["desktop.request", "tasks.list"]);
    expect(rpcDispatchLiterals(source)).toEqual(["tasks.list", "tasks.save"]);
    expect(remoteRpcCallLiterals(source).sort()).toEqual(["desktop.request", "tasks.list"]);
    expect(
      remoteRpcCallLiterals(`
      import {remoteRequest as send} from "./connections";
      send(machine, "unsupported.real.rpc", {});
      assistantRequest({op: "notes.get"});
      describe({method: "desktop.status"});
    `),
    ).toEqual(["unsupported.real.rpc"]);
    expect(allowlist().has("unsupported.real.rpc")).toBe(false);
    for (const name of ["desktop.status", "desktop.stop"]) {
      expect(getHostRpcMethod(name)).toBeUndefined();
      expect(hostMethods().has(name)).toBe(false);
      expect(allowlist().has(name)).toBe(false);
    }
    expect(getHostRpcMethod("desktop.request")).toBeDefined();
    expect(allowlist().has("desktop.request")).toBe(true);
  });
  it("connects every Crew control to both host dispatch and the native bridge", () => {
    const allowed = allowlist();
    const served = hostMethods();
    for (const action of [
      "active.list",
      "member.ask",
      "list",
      "save",
      "delete",
      "deleteRun",
      "agent.save",
      "agent.delete",
      "start",
      "get",
      "inspect",
      "pause",
      "resume",
      "stop",
      "assign",
      "request",
      "resolve",
      "accept",
      "finish",
    ]) {
      const method = `crews.${action}`;
      expect(served.has(method), `${method} must exist on the host`).toBe(true);
      expect(allowed.has(method), `${method} must pass the native bridge`).toBe(true);
    }
    expect(allowed.has("crews.deleteAll")).toBe(false);
  });
  it("lets through every host method the desktop app calls", () => {
    const allowed = allowlist();
    const served = hostMethods();
    const missing = new Set<string>();
    const sources = sourceFiles(join(root, "src")).map((file) => ({
      file,
      source: readFileSync(file, "utf8"),
    }));
    const constants = new Map(sources.flatMap(({ source }) => [...methodConstants(source)]));
    for (const { file, source } of sources) {
      for (const method of rpcCallLiterals(source, file)) {
        if (served.has(method) && !allowed.has(method) && !NOT_REMOTE_CALLS.has(method))
          missing.add(method);
      }
      // Actual transport calls are checked even when the canonical WS registry
      // has no entry for an existing HTTP method. Never filter these literals.
      for (const method of remoteRpcCallLiterals(source, file, constants)) {
        if (!allowed.has(method)) missing.add(method);
      }
    }
    expect([...missing].sort()).toEqual([]);
    // Parses every source file under src/; CPU-bound under the parallel suite.
  }, 30_000);

  it("sees this computer's Host calls, also when a constant names the method", () => {
    const source = `
      const THING_READ_METHOD = "things.read";
      localHostRequest("local.call", {});
      hostRequest<string>("owner.call");
      localHostRequest<number>(THING_READ_METHOD, {});
      remoteRequest(machine, THING_READ_METHOD, {});
    `;
    expect(remoteRpcCallLiterals(source, "fixture.ts", methodConstants(source)).sort()).toEqual([
      "local.call",
      "owner.call",
      "things.read",
    ]);
  });

  it("keeps raw development-server relay operations behind their dedicated native gateway", () => {
    const allowed = allowlist();
    const served = hostMethods();
    for (const action of ["Check", "Open", "Read", "Write", "Close"]) {
      const method = `devServers.bridge${action}`;
      expect(served.has(method), `${method} must remain available to the dedicated gateway`).toBe(
        true,
      );
      expect(allowed.has(method), `${method} must not pass the generic desktop bridge`).toBe(false);
    }
  });

  it("forwards sprint lifecycle and source synchronization without opening arbitrary methods", () => {
    const allowed = allowlist();
    const served = hostMethods();
    for (const method of [
      "tasks.snapshotWithCursor",
      "tasks.events",
      ...[
        "list",
        "get",
        "create",
        "update",
        "start",
        "complete",
        "archive",
        "plan",
        "report",
        "ingest",
        "epicContext",
      ].map((action) => `sprints.${action}`),
    ]) {
      expect(served.has(method), `${method} must exist on the host`).toBe(true);
      expect(allowed.has(method), `${method} must pass the native bridge`).toBe(true);
    }
    expect(allowed.has("sprints.delete")).toBe(false);
    expect(allowed.has("sprints.execute")).toBe(false);
    expect(allowed.has("tasks.events.delete")).toBe(false);
  });

  it("keeps decision-model API keys local through a parameter-aware native guard", () => {
    const allowed = allowlist();
    for (const method of ["decisionModels.sources.add", "decisionModels.sources.update"]) {
      expect(allowed.has(method), `${method} must forward keyless source edits`).toBe(true);
    }
    const native = readFileSync(join(root, "src-tauri", "src", "remote.rs"), "utf8");
    expect(native).toContain('params.get("apiKey").is_some()');
    expect(native).toContain('machine.local_host && is_local_sync(&machine, "")');
    const gateway = readFileSync(join(root, "host", "server", "rpc-decision-models.ts"), "utf8");
    expect(gateway).toContain("assertLocalKeyCaller(request)");
  });

  it("forwards multi-segment and underscore methods called by conversation tools", () => {
    const allowed = allowlist();
    const served = hostMethods();
    const missing = new Set<string>();
    const files = [...sourceFiles(join(root, "src", "features", "host-tools"))];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const method of rpcCallLiterals(source, file)) {
        if (served.has(method) && !allowed.has(method)) missing.add(method);
      }
      for (const method of remoteRpcCallLiterals(source, file)) {
        if (!allowed.has(method)) missing.add(method);
      }
    }
    expect([...missing].sort()).toEqual([]);
  });

  it("forwards each device operation composed by the conversation tools", () => {
    // SessionHostTools uses `devices.${method}`, which the literal scan above
    // cannot see. These are the DevicePanelApi operations sent to DeviceHost.
    const allowed = allowlist();
    const served = hostMethods();
    for (const action of [
      "status",
      "setup",
      "start",
      "stop",
      "list",
      "boot",
      "capture",
      "action",
    ]) {
      const method = `devices.${action}`;
      expect(served.has(method), `${method} must exist on the host`).toBe(true);
      expect(allowed.has(method), `${method} must pass the native bridge`).toBe(true);
    }
  });

  it("sees native commands named by literals, conditionals, wrappers and renamed or dynamic imports", () => {
    const source = `
      import { invoke as send, isTauri } from "@tauri-apps/api/core";
      send("plain_command", {});
      send<string>(flag ? "first_branch" : "second_branch");
      send(name);
      send(\`template_command\`);
      other("not_native");
      const request = <T,>(command: string, params = {}) =>
        local ? send<T>(command, params) : remote(command);
      request("wrapped_command");
      async function run(index: number, name: string) {
        return send(name, { index });
      }
      run(1, "declared_wrapper");
      async function late() {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("dynamic_command");
      }
    `;
    expect(tauriInvokeCommands(source, "fixture.ts").sort()).toEqual([
      "declared_wrapper",
      "dynamic_command",
      "first_branch",
      "plain_command",
      "second_branch",
      "template_command",
      "wrapped_command",
    ]);
    expect(tauriInvokeCommands(`invoke("no_import");`, "fixture.ts")).toEqual([]);
  });

  it("registers every native command the renderer invokes by name", () => {
    const registered = nativeHandlers();
    expect(registered.has("remote_request")).toBe(true);
    const missing = new Set<string>();
    for (const file of sourceFiles(join(root, "src"))) {
      for (const command of tauriInvokeCommands(readFileSync(file, "utf8"), file))
        if (!registered.has(command) && !REMOTE_ONLY_COMMANDS.has(command))
          missing.add(`${command} (${relative(root, file)})`);
    }
    // A command the renderer calls but `generate_handler!` lacks fails only in the built app.
    expect([...missing].sort()).toEqual([]);
  }, 30_000);

  it("forwards the methods the call scan cannot see", () => {
    const allowed = allowlist();
    // Named by a constant a local wrapper sends, or spelled without a dot.
    const quota = [HOST_USAGE_QUOTA_HISTORY_METHOD, HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD];
    expect(quota).toEqual(["usage.quotaHistory.read", "usage.quotaHistory.import"]);
    const owner = readFileSync(join(root, "host", "server", "owner-rpc.ts"), "utf8");
    for (const method of quota) {
      expect(allowed.has(method), method).toBe(true);
      expect(owner, method).toContain(`"${method}"`);
    }
    const providers = readFileSync(join(root, "host", "server", "rpc-providers.ts"), "utf8");
    for (const method of [
      "generic_acp_list",
      "generic_acp_registry",
      "generic_acp_install",
      "generic_acp_cancel_install",
      "generic_acp_remove",
      "generic_acp_save",
      "handoff_history_save",
    ]) {
      expect(allowed.has(method), method).toBe(true);
      expect(providers, method).toContain(`case "${method}"`);
      expect(localOnly().has(method), `${method} also serves remote projects`).toBe(false);
    }
  });

  it("keeps the methods that only mean this computer's Host away from other machines", () => {
    const allowed = allowlist();
    const local = localOnly();
    expect(local.size).toBeGreaterThan(0);
    for (const method of local) expect(allowed.has(method), method).toBe(true);
    for (const method of ["harness.command", "composerDrafts.set", "sessions.import"])
      expect(local.has(method), method).toBe(true);
    const native = readFileSync(join(root, "src-tauri", "src", "remote.rs"), "utf8");
    const start = native.indexOf("fn remote_request_blocking(");
    const guard = native.indexOf("local_host_method_allowed(", start);
    expect(guard).toBeGreaterThan(start);
    expect(native.slice(guard, guard + 160)).toContain(
      'machine.local_host && is_local_sync(&machine, "")',
    );
    expect(guard).toBeLessThan(native.indexOf("machine_rpc_for_consumer(", start));
  });

  it("recognizes visual and PR routes without authorizing adjacent operations", () => {
    const allowed = allowlist();
    const pullRequests = Object.keys(PULL_REQUESTS_RPC);
    expect(pullRequests.length).toBeGreaterThan(0);
    for (const method of pullRequests) {
      expect(allowed.has(method), `${method} must pass the native bridge`).toBe(true);
    }
    for (const method of [
      "devices.sources.list",
      "devices.sources.save",
      "devices.sources.remove",
      "devices.sources.connect",
      "browser.dialog",
      "browser.appearance",
      "browser.annotation.parent",
      "browser.annotation.traverse",
      "sessions.approvalGrants.list",
      "sessions.approvalGrants.revoke",
      "sessions.contextual.preview",
    ]) {
      expect(allowed.has(method), `${method} must pass the native bridge`).toBe(true);
    }
    for (const method of [
      "removed.feature",
      "devices.exec",
      "devices.sources.anything",
      "pullRequests.anything",
      "removed.pr-feature",
    ]) {
      expect(allowed.has(method), `${method} must remain unsupported`).toBe(false);
    }
  });
});
