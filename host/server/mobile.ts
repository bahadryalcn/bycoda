import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { hubSignInRequests } from "../mcp/hub/oauth/sign-in-requests";
import { McpHttp } from "../mcp/mcp-http";
import { LanDiscovery } from "../mobile/lan-discovery";
import { MobileLanAccess, tailnetMobileAddresses } from "../mobile/mobile-lan";
import { currentHostname } from "../mobile/mobile-network";
import { MobilePairing } from "../mobile/mobile-pairing";
import { createMobileRoutes } from "../mobile/mobile-routes";
import { NearbyRequests } from "../mobile/nearby-requests";
import { DesktopTlsAccess } from "../security/desktop-tls";
import { createDeviceProofGate } from "../security/device-proof";
import { MobileTlsAuthority } from "../security/mobile-tls";
import { ExternalTunnels } from "../tunnels/tunnels";
import type { ServerBindings } from "./bindings";
export function createMobileRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "server"
    | "tunnelIngress"
    | "featureDirectory"
    | "tunnelsOverride"
    | "mcpHub"
    | "social"
    | "conversationAccess"
    | "conversationDesktop"
    | "conversationDelegation"
    | "conversationSecrets"
    | "runtimeLogAccess"
    | "runtimeLogs"
    | "refreshLogSources"
    | "conversationWorkspace"
    | "projectSessionList"
    | "localSessionReference"
    | "pushNotifications"
  >,
) {
  const mobilePairing = new MobilePairing({
    environmentId: dependencies.engine.store.environmentId,
    hasDeviceHash: async (hash) =>
      !!(await dependencies.engine.store.db
        .prepare("SELECT id FROM devices WHERE hash=?")
        .get(hash)),
    canIssuePairing: async (hash) =>
      !!(await dependencies.engine.store.db
        .prepare("SELECT id FROM devices WHERE hash=? AND management>0")
        .get(hash)),
    deviceProofKeys: async () =>
      (await dependencies.engine.store.db.prepare("SELECT hash FROM devices").all()).map((device) =>
        String(device.hash),
      ),
    proofOrigins: async () => {
      const address = dependencies.server.address();
      const local =
        address && typeof address !== "string"
          ? [
              `http://127.0.0.1:${address.port}`,
              `http://localhost:${address.port}`,
              `http://[::1]:${address.port}`,
            ]
          : [];

      return [
        ...new Set([
          ...local,
          ...(await proofRoutes()).map((route) => route.endpoint),
          // Desktops pair and verify routes over this Host's live tunnels, whatever the provider,
          // even when phones over public tunnels is off; phone redemption and tunnel ingress still
          // refuse phones.
          ...tunnels.publicHostOrigins(),
          ...tunnels.publicPhoneUrls(),
          // Private desktop TLS on the home network and Tailscale addresses.
          ...desktopTls.proofOrigins(),
        ]),
      ];
    },
    phonesOverPublic: () => tunnels.allowsPhonesOverPublic(),
    issueDevice: async (name, kind, proofKey, replacement, options) =>
      await dependencies.engine.store.issueDevice(
        name,
        kind,
        false,
        proofKey,
        replacement,
        options,
      ),
    transaction: async (action) => await dependencies.engine.store.transaction(action),
    // A first paired phone puts phone access in use; open the Tailscale route right away.
    onPaired: () => void mobileTailnet.refresh().catch(() => {}),
  });
  const mobileIngressSecret = `${randomUUID()}${randomUUID()}`;
  // One gate and one replay cache for every device-credential entry point of this Host.
  const deviceProofGate = createDeviceProofGate({
    environmentId: dependencies.engine.store.environmentId,
    mobileIngressSecret: () => mobileIngressSecret,
    authority: (token) => dependencies.engine.store.deviceAuthority(token),
    completeReplacement: (token) => dependencies.engine.store.completeDeviceReplacement(token),
  });
  const hostPort = () => {
    const address = dependencies.server.address();
    if (!address || typeof address === "string") throw new Error("Host is not listening.");
    return address.port;
  };
  const tlsOptions = {
    ingressSecret: mobileIngressSecret,
    tlsAuthority: new MobileTlsAuthority(
      join(dependencies.featureDirectory, "mobile-tls.json"),
      dependencies.engine.store.environmentId,
    ),
  };
  const mobileLan = new MobileLanAccess(
    join(dependencies.featureDirectory, "mobile-lan.json"),
    dependencies.engine.store.environmentId,
    hostPort,
    undefined,
    undefined,
    tlsOptions,
  );
  // The same encrypted phone listener on this computer's Tailscale address only: private to
  // the tailnet by construction, with no Tailscale Serve or Funnel configuration involved.
  const mobileTailnet = new MobileLanAccess(
    join(dependencies.featureDirectory, "mobile-tailnet.json"),
    dependencies.engine.store.environmentId,
    hostPort,
    tailnetMobileAddresses,
    undefined,
    tlsOptions,
    "tailscale",
    // Phone access in use opens this listener without a separate choice (a saved off wins).
    // Host fixtures under Vitest must not bind real network interfaces.
    process.env.VITEST
      ? undefined
      : () =>
          mobileLan.usedByPhones(
            async () =>
              !!(await dependencies.engine.store.db
                .prepare("SELECT id FROM devices WHERE kind='phone' AND management<>2 LIMIT 1")
                .get()),
          ),
  );
  // Desktop-to-desktop TLS on private addresses, terminated here and relayed to the tunnel
  // ingress, so credentials, device proof and the phone policy match a public tunnel.
  const desktopTls = new DesktopTlsAccess({
    stateFile: join(dependencies.featureDirectory, "desktop-access.json"),
    environmentId: dependencies.engine.store.environmentId,
    machineName: currentHostname().slice(0, 120),
    tlsAuthority: tlsOptions.tlsAuthority,
    tunnelIngressPort: () => dependencies.tunnelIngress.port(),
    // Host fixtures under Vitest must not bind real network interfaces unless a test asks.
    defaultEnabled: !process.env.VITEST,
  });
  const lanDiscovery = new LanDiscovery({
    environmentId: dependencies.engine.store.environmentId,
    machineName: desktopTls.machineName,
    status: () => desktopTls.status(),
  });
  const nearbyRequests = new NearbyRequests({
    environmentId: dependencies.engine.store.environmentId,
    access: () => desktopTls.status(),
    peerOf: (port) => desktopTls.peerOf(port),
  });
  const tunnels =
    dependencies.tunnelsOverride ??
    new ExternalTunnels(
      join(dependencies.featureDirectory, "tunnels"),
      dependencies.engine.store.environmentId,
      // Public tunnels reach the Host only through its tunnel ingress listener, so a
      // tunnelled request is never taken for this computer or for a phone route.
      () => {
        const port = dependencies.tunnelIngress.port();
        if (port === undefined) throw new Error("Host is not listening.");
        return `http://127.0.0.1:${port}`;
      },
      {
        reservedPorts: () => {
          const address = dependencies.server.address();
          return address && typeof address !== "string" ? [String(address.port)] : [];
        },
      },
    );
  const proofRoutes = createMobileRoutes({
    lan: () => mobileLan.status({ includeNetworkHint: false }),
    tailnet: () => mobileTailnet.status({ includeNetworkHint: false }),
  });
  async function mcpBridgeMetadata(scope: "conversation" | "runtime-logs" | "social") {
    const address = dependencies.server.address();
    const local = address && typeof address !== "string" && address.address === "127.0.0.1";
    const mcpUrl =
      local && !(scope === "social" && (await dependencies.social.isDelegated?.()))
        ? `http://127.0.0.1:${address.port}/mcp/${scope}`
        : undefined;
    return {
      command: process.execPath,
      args: [process.argv[1]],
      ...(mcpUrl ? { mcpUrl } : {}),
      // The describe call has no session, so only global hub servers are published here.
      ...(scope === "conversation" && mcpUrl ? await dependencies.mcpHub.externalMcp(mcpUrl) : {}),
    };
  }
  const mcpHttp = new McpHttp({
    store: dependencies.engine.store,
    social: dependencies.social,
    conversationAccess: dependencies.conversationAccess,
    conversationDesktop: dependencies.conversationDesktop,
    delegateModelCount: (caller) => dependencies.conversationDelegation.delegateModelCount(caller),
    agentCapabilities: (caller) =>
      dependencies.conversationDelegation.availableCapabilities(caller),
    agentRole: (sessionId) => dependencies.conversationDelegation.agentRole(sessionId),
    mcpDelegation: (sessionId, settings) =>
      dependencies.conversationDelegation.mcpDelegation(sessionId, settings),
    redactProjectResult: (projectId, value) =>
      dependencies.conversationSecrets.redact(projectId, value),
    runtimeLogAccess: dependencies.runtimeLogAccess,
    runtimeLogs: dependencies.runtimeLogs,
    refreshLogSources: dependencies.refreshLogSources,
    conversationWorkspace: dependencies.conversationWorkspace,
    projectSessions: dependencies.projectSessionList,
    sessionReference: dependencies.localSessionReference,
    hub: dependencies.mcpHub,
    notifyMcpConsent: (consentId) =>
      void dependencies.pushNotifications
        .mcpConsent(consentId)
        .catch((error: unknown) => console.warn("MCP consent push failed:", error)),
    // The owner's remote MCP setting and the live public tunnels it admits.
    remote: tunnels,
  });
  // Sessions' MCP sign-in requests reach the owner's phones; desktops read them by polling.
  hubSignInRequests(dependencies.mcpHub).connect({
    notify: (signInId) =>
      void dependencies.pushNotifications
        .mcpSignIn(signInId)
        .catch((error: unknown) => console.warn("MCP sign-in push failed:", error)),
    describe: async ({ projectId, sessionId }) => {
      const store = dependencies.engine.store;
      const [project, session] = await Promise.all([
        projectId ? store.project(projectId).catch(() => undefined) : undefined,
        store.session(sessionId).catch(() => undefined),
      ]);
      return {
        ...(project ? { projectName: project.name, projectCwd: project.cwd } : {}),
        ...(session?.session.title ? { sessionTitle: session.session.title } : {}),
      };
    },
  });
  return {
    mobilePairing,
    mobileIngressSecret,
    deviceProofGate,
    mobileLan,
    mobileTailnet,
    desktopTls,
    lanDiscovery,
    tunnels,
    nearbyRequests,
    mcpBridgeMetadata,
    mcpHttp,
  };
}
