import type { ServerResponse } from "node:http";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { readLoadingPolicy, writeLoadingPolicy } from "../hub/load-policy";
import { hubGatewayTools } from "../hub/external-tools";
import { McpConnectionError } from "../hub/http-client";
import { JiraCredentialsError } from "../hub/jira-check";
import { trustsToolAnnotations } from "../hub/approval-policy";
import { isLegacyControlClient } from "../hub/policy";
import { sharingOf, type McpHub } from "../hub/hub";
import { isOAuthMethod, isSignInRequestMethod, oauthRpc, signInRequestRpc } from "../hub/oauth/rpc";
import {
  nativeMcpConfig,
  nativeMcpConfigInput,
  NativeMcpConfigUnavailableError,
} from "../native-config";
import {
  PROVIDER_MCP_COMMANDS,
  providerMcpCommand,
  type ProviderMcpCommand,
} from "../provider-mcp";
import type { McpTokens } from "../mcp-tokens";
import type { McpHttpOptions } from "../mcp-http";
import type { McpOAuthServer } from "../oauth-server/server";
import { OAUTH_GRANT_PREFIX } from "../oauth-server/tokens";
import type { BuiltInMcpSessions } from "./built-in-sessions";

const PROJECT_CREDENTIAL_INPUT = z.strictObject({
  global: z.literal(true).optional(),
  projectId: z.string().min(1).max(256).optional(),
  cwd: z.string().min(1).max(4096).optional(),
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  values: z.record(z.string(), z.string()).optional(),
  merge: z.boolean().optional(),
});
const PROJECT_CREDENTIAL_METHODS = new Set([
  "mcp.projectCredentials.status",
  "mcp.projectCredentials.set",
  "mcp.projectCredentials.clear",
]);
const LOADING_SET_INPUT = z.object({
  mode: z.enum(["onDemand", "always"]),
  direct: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).max(200),
  expectedRevision: z.number().int().nonnegative(),
  /** Owner action: replace a corrupt loading file, keeping the damaged copy beside it. */
  repair: z.boolean().optional(),
});
const REMOTE_SET_INPUT = z.strictObject({ enabled: z.boolean() });

type RecordedCheck =
  | { checkedAt: number; toolCount: number; tools: string[]; undeclaredTools?: string[] }
  | { checkedAt: number; failed: true; reason?: string };

/** Owner RPCs for MCP Settings: tokens, loading policy, Hub servers, checks, config and credentials. */
export class McpOwnerRpc {
  private readonly hub: McpHub;
  private readonly lastChecks = new Map<
    string,
    {
      fingerprint: string;
      check: RecordedCheck;
    }
  >();

  constructor(
    private readonly options: Pick<McpHttpOptions, "store" | "hub" | "remote">,
    private readonly tokens: McpTokens,
    private readonly builtIn: BuiltInMcpSessions,
    private readonly now: () => number,
    private readonly oauth: McpOAuthServer,
  ) {
    this.hub = options.hub;
  }

  /** Registered after the ordinary owner RPC authentication and protocol checks. */
  async rpc(
    method: unknown,
    input: Record<string, unknown>,
    token: string,
    response: ServerResponse,
    peerAddress?: string,
  ): Promise<Awaited<boolean>> {
    if (
      typeof method !== "string" ||
      !(
        method.startsWith("mcp.tokens.") ||
        method.startsWith("mcp.hub.loading.") ||
        method === "mcp.hub.servers" ||
        method === "mcp.hub.probe" ||
        method === "mcp.config.call" ||
        method === "mcp.remote.status" ||
        method === "mcp.remote.set" ||
        PROJECT_CREDENTIAL_METHODS.has(method) ||
        isOAuthMethod(method)
      )
    )
      return false;
    if (!(await this.options.store.authenticated(token)))
      throw new Error("Owner device credential required.");
    const result = await this.options.store.db.withAuthorization(
      () => this.options.store.authenticated(token),
      async () => {
        if (method === "mcp.hub.loading.get") {
          if (input.rescan === true) this.hub.recheckInventory();
          return await this.loadingGet(await this.projectScopedInput(input));
        }
        if (method === "mcp.hub.loading.set") return await this.loadingSet(input);
        if (method === "mcp.remote.status" || method === "mcp.remote.set")
          return await this.remoteAccess(method, input);
        if (method === "mcp.hub.probe") {
          if (
            input.cwd !== undefined &&
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peerAddress ?? "")
          )
            throw new Error("A remote MCP connection test requires a Host project ID.");
          const { name, cwd } = await this.projectScopedInput(input);
          if (
            typeof name !== "string" ||
            !/^[A-Za-z0-9._-]{1,64}$/.test(name) ||
            (cwd !== undefined &&
              (typeof cwd !== "string" ||
                !isAbsolute(cwd) ||
                !(await stat(cwd).catch(() => undefined))?.isDirectory()))
          )
            throw new Error("Choose an MCP server and an existing project directory.");
          const owner = () => this.options.store.authenticated(token);
          if (!(await owner())) throw new Error("Owner device credential required.");
          const cwdStr = typeof cwd === "string" ? cwd : undefined;
          const reader = hubGatewayTools(this.hub);
          const result = await reader.probe(name, cwdStr).catch((error: unknown) => ({
            checkedAt: this.now(),
            failed: true as const,
            reason: error instanceof McpConnectionError ? error.reason : "unavailable",
            ...(error instanceof JiraCredentialsError ? { credentialName: "JIRA_API_TOKEN" } : {}),
          }));
          if (!(await owner())) throw new Error("Owner device credential required.");
          await this.recordCheck(cwdStr, name, result).catch(() => undefined);
          return result;
        }
        if (method === "mcp.hub.servers") {
          if (
            input.cwd !== undefined &&
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peerAddress ?? "")
          )
            throw new Error("A remote Hub server request requires a Host project ID.");
          const { projectId: _projectId, cwd, ...change } = await this.projectScopedInput(input);
          if (
            cwd !== undefined &&
            (typeof cwd !== "string" ||
              !isAbsolute(cwd) ||
              !(await stat(cwd).catch(() => undefined))?.isDirectory())
          )
            throw new Error("Choose an existing project directory.");
          const authorize = async () => {
            if (!(await this.options.store.authenticated(token)))
              throw new Error("Owner device credential required.");
          };
          await authorize();
          const result = await this.hub.manageServer(
            change,
            typeof cwd === "string" ? cwd : undefined,
            authorize,
          );
          await authorize();
          if (change.action === "setReadTools" && "revision" in result)
            this.keepRecordedChecks(String(change.revision), String(result.revision));
          else if (change.action !== "get")
            this.clearRecordedChecks(typeof change.name === "string" ? change.name : undefined);
          return result;
        }
        if (method === "mcp.config.call") {
          const parsed = nativeMcpConfigInput.safeParse(input);
          if (!parsed.success) throw new Error("Invalid MCP configuration operation.");
          const { projectId, command, args } = parsed.data;
          const cwd = projectId ? await this.projectDirectory(projectId) : undefined;
          // Provider-CLI operations run on this Host; the rest go through the desktop helper.
          const providerCommand = (PROVIDER_MCP_COMMANDS as readonly string[]).includes(command)
            ? (command as ProviderMcpCommand)
            : undefined;
          const result = providerCommand
            ? await providerMcpCommand(providerCommand, args, {
                cwd,
                dataDir: dirname(this.options.store.attachmentDir),
              })
            : await nativeMcpConfig(
                command as Parameters<typeof nativeMcpConfig>[0],
                args,
                cwd,
                () => this.options.store.authenticated(token),
              ).catch((error: unknown) => {
                if (!(error instanceof NativeMcpConfigUnavailableError)) throw error;
                // The Host hub still publishes its secret-free inventory by alias.
                // Never manufacture provider rows with paths, scopes, or health.
                if (command === "mcp_discover")
                  return { connections: [], warnings: [], nativeConfigAvailable: false };
                throw error;
              });
          if (
            command === "mcp_add" ||
            command === "mcp_set_enabled" ||
            command === "mcp_server_config_write" ||
            command === "claude_mcp_remove"
          )
            this.hub.refreshConfiguration();
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          return result;
        }
        if (PROJECT_CREDENTIAL_METHODS.has(method)) {
          const result = await this.projectCredentials(method, input, peerAddress, token);
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          if (method !== "mcp.projectCredentials.status")
            this.clearRecordedChecks(typeof input.name === "string" ? input.name : undefined);
          return result;
        }
        // Consents of the Host's own authorization server; any owner device may answer.
        if (method === "mcp.oauth.consents.list")
          return { consents: await this.oauth.consents.list() };
        if (method === "mcp.oauth.consents.decide")
          return await this.oauth.consents.decide(input, (id) => this.options.store.project(id));
        // Sessions' sign-in requests; a phone cannot receive the redirect, so it pastes it back.
        if (isSignInRequestMethod(method)) {
          const kind = (await this.options.store.deviceAuthority(token))?.kind;
          return signInRequestRpc(this.hub, method, input, kind === "phone" ? "paste" : "relay");
        }
        if (isOAuthMethod(method)) {
          const scoped = await this.projectScopedInput(input);
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          const result = await oauthRpc(this.hub, method, scoped);
          if (method === "mcp.oauth.signOut" || method === "mcp.oauth.complete")
            this.clearRecordedChecks(typeof scoped.name === "string" ? scoped.name : undefined);
          return result;
        }
        if (method === "mcp.tokens.create") return await this.tokens.create(input);
        if (method === "mcp.tokens.list")
          return {
            tokens: await this.tokens.list(),
            hubScope: true,
            oauthClients: await this.oauth.tokens.grants(),
          };
        if (method === "mcp.tokens.revoke")
          return typeof input.id === "string" && input.id.startsWith(OAUTH_GRANT_PREFIX)
            ? { revoked: await this.oauth.tokens.revokeGrant(input.id) }
            : await this.tokens.revoke(input.id);
        throw new Error("Unsupported token operation.");
      },
    );
    response.end(JSON.stringify({ result }));
    return true;
  }

  /** The owner's remote MCP setting (off by default) and the public addresses to give clients. */
  private async remoteAccess(method: string, input: Record<string, unknown>) {
    const remote = this.options.remote;
    if (method === "mcp.remote.set") {
      const parsed = REMOTE_SET_INPUT.safeParse(input);
      if (!parsed.success) throw new Error("Invalid remote MCP access setting.");
      if (!remote) throw new Error("Remote MCP access is unavailable on this Host.");
      await remote.setRemoteMcp(parsed.data);
    }
    return remote
      ? {
          enabled: remote.allowsRemoteMcp(),
          urls: remote.remoteMcpOrigins().map((origin) => `${origin}/mcp`),
        }
      : { enabled: false, urls: [] };
  }

  private async projectDirectory(projectId: string) {
    const project = await this.options.store.project(projectId);
    if (!project || !isAbsolute(project.cwd)) throw new Error("Unknown Host project.");
    if (!(await stat(project.cwd).catch(() => undefined))?.isDirectory())
      throw new Error("Project directory does not exist on this machine.");
    return project.cwd;
  }

  private async projectScopedInput(input: Record<string, unknown>) {
    const { projectId, ...rest } = input;
    if (projectId === undefined) {
      const cwd = rest.cwd;
      return typeof cwd === "string" && isAbsolute(cwd)
        ? { ...rest, cwd: await realpath(cwd).catch(() => cwd) }
        : rest;
    }
    if (
      typeof projectId !== "string" ||
      !projectId ||
      projectId.length > 256 ||
      rest.cwd !== undefined
    )
      throw new Error("Choose one project for this MCP request.");
    return { ...rest, cwd: await this.projectDirectory(projectId) };
  }

  private async projectCredentials(
    method: string,
    input: Record<string, unknown>,
    peer: string | undefined,
    token: string,
  ) {
    const parsed = PROJECT_CREDENTIAL_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid project MCP credentials request.");
    const { projectId, cwd: localCwd, global, name, values, merge } = parsed.data;
    if ([projectId, localCwd, global].filter(Boolean).length !== 1)
      throw new Error("Choose a project for MCP credentials.");
    let cwd: string | undefined;
    if (projectId) cwd = await this.projectDirectory(projectId);
    else if (!global) {
      if (
        !localCwd ||
        !isAbsolute(localCwd) ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer ?? "")
      )
        throw new Error("A remote MCP credential request requires a Host project ID.");
      const canonical = await realpath(localCwd).catch(() => undefined);
      if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory())
        throw new Error("Project directory does not exist.");
      cwd = canonical;
    }
    if (!(await this.options.store.authenticated(token)))
      throw new Error("Owner device credential required.");
    if (method === "mcp.projectCredentials.clear")
      return await this.hub.clearProjectCredentials(cwd, name);
    if (method === "mcp.projectCredentials.status")
      return await this.hub.projectCredentialStatus(cwd, name);
    if (!values) throw new Error("Provide project MCP credential values.");
    return await this.hub.setProjectCredentials(
      cwd,
      name,
      values,
      merge ? { merge: true } : undefined,
    );
  }

  private checkKey(cwd: string | undefined, name: string) {
    return JSON.stringify([cwd ?? "", name]);
  }

  private clearRecordedChecks(name?: string) {
    if (!name) {
      this.lastChecks.clear();
      return;
    }
    for (const key of this.lastChecks.keys()) {
      const parsed = JSON.parse(key) as [string, string];
      if (parsed[1] === name) this.lastChecks.delete(key);
    }
  }

  /** Classifying tools changes the revision but nothing that a connection check has proved. */
  private keepRecordedChecks(before: string, after: string) {
    for (const recorded of this.lastChecks.values())
      recorded.fingerprint = recorded.fingerprint.replaceAll(before, after);
  }

  private checkFingerprint(
    def: {
      kind: string;
      profile?: { revision?: string; enabled?: boolean };
      managed?: { revision?: string };
      oauthClient?: {
        clientId: string;
        issuer?: string;
        tokenEndpoint?: string;
        hasClientSecret?: boolean;
      };
    },
    flags: { signedIn: boolean; projectCred: boolean; customCred: boolean },
  ) {
    return JSON.stringify([
      def.kind,
      def.profile?.revision ?? "",
      def.profile?.enabled !== false,
      def.managed?.revision ?? "",
      def.oauthClient?.clientId ?? "",
      def.oauthClient?.issuer ?? "",
      def.oauthClient?.tokenEndpoint ?? "",
      Boolean(def.oauthClient?.hasClientSecret),
      flags.signedIn,
      flags.projectCred,
      flags.customCred,
    ]);
  }

  private async recordCheck(cwd: string | undefined, name: string, check: RecordedCheck) {
    const def = (await this.hub.inventory(cwd, true)).find((item) => item.name === name);
    if (!def) return;
    const credential = await this.hub.projectCredentialsFor(cwd, def);
    const projectCred = Boolean(credential && (!cwd || credential.scope === "project"));
    const customCred = Boolean(
      credential || (def.profile && Object.keys(def.headers ?? def.env ?? {}).length),
    );
    const signedIn =
      def.kind === "http" && (await this.hub.oauthSignedIn(this.hub.oauthServerRef(def, cwd)));
    const key = this.checkKey(cwd, name);
    this.lastChecks.delete(key);
    this.lastChecks.set(key, {
      fingerprint: this.checkFingerprint(def, { signedIn, projectCred, customCred }),
      check,
    });
    if (this.lastChecks.size > 256) this.lastChecks.delete(this.lastChecks.keys().next().value!);
  }

  /** Policy, corrupt flag and the hub-hosted names that may be listed under `direct`. */
  private async loadingGet(input: Record<string, unknown>) {
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : undefined;
    const { corrupt, ...policy } = await readLoadingPolicy(this.hub.dataDir);
    const inventory = await this.hub.inventory(cwd, true);
    const signedIn = new Set<string>();
    /** Connections the Hub reaches itself; the rest still use a provider's own connection. */
    const hosted = new Set<string>();
    const projectCredentials = new Set<string>();
    const customCredentials = new Set<string>();
    const projectConnections = new Set<string>();
    for (const def of inventory) {
      if (def.profile?.enabled === false) continue;
      if (await this.hub.hubConnects(def, cwd)) hosted.add(def.name);
      const credential = await this.hub.projectCredentialsFor(cwd, def);
      if (credential) {
        customCredentials.add(def.name);
        if (!cwd || credential.scope === "project") projectCredentials.add(def.name);
      }
      if (cwd && (credential?.scope === "project" || (await this.hub.oauthProjectScoped(def, cwd))))
        projectConnections.add(def.name);
      if (def.kind === "http" && (await this.hub.oauthSignedIn(this.hub.oauthServerRef(def, cwd))))
        signedIn.add(def.name);
    }
    // Every hosted connection can be wired into sessions: the Hub serves it under its own
    // address, so launch details and credentials stay on the Host.
    const servers = inventory
      .filter((def) => hosted.has(def.name) && !isLegacyControlClient(def))
      .map((def) => def.name)
      .sort((a, b) => a.localeCompare(b));
    // Secret-free view: command, args, env, url and headers are never copied.
    const hub = inventory
      .map((def) => ({
        name: def.name,
        kind: def.kind,
        source: def.source as string,
        sources: [...def.sources],
        aliases: def.aliases.map((alias) => ({
          provider: alias.provider,
          name: alias.name,
          ...(alias.scope ? { scope: alias.scope } : {}),
        })),
        signedIn: def.kind === "http" && signedIn.has(def.name),
        ...(def.oauthClient ? { oauthClient: def.oauthClient } : {}),
        ...(isLegacyControlClient(def) ? { gatewayClient: true } : {}),
        ...(def.managed ? { managed: def.managed } : {}),
        ...(def.profile
          ? {
              connectionScope:
                def.profile.scope === "project" || projectConnections.has(def.name)
                  ? "project"
                  : "user",
              ...(def.overridesGlobal ||
              (def.profile.scope === "user" && projectConnections.has(def.name))
                ? { overridesGlobal: true }
                : {}),
              ...(!def.managed
                ? {
                    imported: {
                      name: def.profile.id,
                      scope: def.profile.scope,
                      revision: def.profile.revision,
                      enabled: def.profile.enabled,
                      ...(def.profile.source ? { source: def.profile.source } : {}),
                    },
                  }
                : {}),
            }
          : {}),
        // Only a stdio connection owns a process whose sharing the owner can choose.
        ...(def.kind === "stdio" && def.profile
          ? { sharing: { choice: def.profile.sharing ?? null, effective: sharingOf(def) } }
          : {}),
        // A repository file can name any server, so its tools always ask.
        ...(def.profile && trustsToolAnnotations(def.sources)
          ? { readTools: def.profile.readTools ?? [] }
          : {}),
        ...(cwd || def.managed || def.profile
          ? { projectCredentialsConfigured: projectCredentials.has(def.name) }
          : {}),
        ...(customCredentials.has(def.name) ||
        (def.profile && Object.keys(def.headers ?? def.env ?? {}).length)
          ? { credentialsConfigured: true }
          : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const lastChecks: Record<string, RecordedCheck> = {};
    for (const def of inventory) {
      const key = this.checkKey(cwd, def.name);
      const recorded = this.lastChecks.get(key);
      if (!recorded) continue;
      const expected = this.checkFingerprint(def, {
        signedIn: def.kind === "http" && signedIn.has(def.name),
        projectCred: projectCredentials.has(def.name),
        customCred: Boolean(
          customCredentials.has(def.name) ||
          (def.profile && Object.keys(def.headers ?? def.env ?? {}).length),
        ),
      });
      if (recorded.fingerprint === expected) lastChecks[def.name] = recorded.check;
      else this.lastChecks.delete(key);
    }
    return {
      policy,
      corrupt: corrupt === true,
      servers,
      inventory: hub,
      discovery: await this.hub.discoveryStatus(cwd),
      nativeMcpMayLoad: [
        ...new Set(inventory.flatMap((def) => def.aliases.map((alias) => alias.provider))),
      ].filter((provider) =>
        ["cursor", "grok", "antigravity", "hermes", "oh-my-pi"].includes(provider),
      ),
      managedServers: true,
      connectionChecks: true,
      builtInSessions: await this.builtIn.list(cwd),
      ...(Object.keys(lastChecks).length ? { lastChecks } : {}),
      ...this.memoryStops(inventory),
    };
  }

  /** Hub processes stopped for staying over the memory limit, for connections in this view. */
  private memoryStops(inventory: readonly { name: string }[]) {
    const { memoryLimitBytes, memoryStops } = this.hub.memoryReport();
    const names = new Set(inventory.map((def) => def.name));
    const stops = memoryStops.filter((stop) => names.has(stop.name));
    return stops.length ? { memoryLimitBytes, memoryStops: stops } : {};
  }

  private async loadingSet(input: Record<string, unknown>) {
    const parsed = LOADING_SET_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid MCP loading policy.");
    // Refuses while the stored file is corrupt unless the owner explicitly repairs it.
    const policy = await writeLoadingPolicy(
      this.hub.dataDir,
      { version: 1, mode: parsed.data.mode, direct: parsed.data.direct },
      parsed.data.expectedRevision,
      { repair: parsed.data.repair === true },
    );
    this.hub.resetPublications();
    return { policy, corrupt: false };
  }
}
