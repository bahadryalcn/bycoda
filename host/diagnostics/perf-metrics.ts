import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { AsyncLocalStorage } from "node:async_hooks";

export const syncDbTiming = new AsyncLocalStorage<{
  dbWaitMs: number;
  work?: Promise<unknown>;
}>();

const BUCKETS = 768;
const RATIO = 1.05;
const MIN_MS = 0.001;
const LOG_RATIO = Math.log(RATIO);
/** The window `recentLoopMaxMs` reports over before it starts a new one. */
const LOOP_WINDOW_MS = 10_000;
// Static RPC and MCP labels plus headroom; 768 buckets x 8 bytes each.
export const MAX_METRICS = 672;
type Distribution = { buckets: Float64Array; count: number; max: number };

/** Fixed-size, cumulative histograms. Percentiles use upper bucket bounds
 * (at most 5% error above 1us, except the final overflow bucket); max is exact.
 * No samples, arguments, results, errors, credentials or request IDs are kept.
 */
export class PerfMetrics {
  private readonly series = new Map<string, Distribution>();
  private loop?: ReturnType<typeof monitorEventLoopDelay>;
  private recentLoop?: ReturnType<typeof monitorEventLoopDelay>;
  private loopWindowAt = 0;
  private users = 0;

  constructor(names: readonly string[] = []) {
    this.register("other");
    for (const name of names) this.register(name);
  }

  /** Only register static code-owned labels, NEVER request-derived strings.
   * Unknown runtime labels are aggregated into `other`, without retaining them.
   */
  register(name: string) {
    if (this.series.size >= MAX_METRICS || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(name)) return;
    if (!this.series.has(name))
      this.series.set(name, { buckets: new Float64Array(BUCKETS), count: 0, max: 0 });
  }

  recordDuration(name: unknown, milliseconds: number) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
    const entry = (typeof name === "string" && this.series.get(name)) || this.series.get("other")!;
    const bucket =
      milliseconds === 0
        ? 0
        : Math.min(
            BUCKETS - 1,
            Math.max(1, Math.ceil(Math.log(milliseconds / MIN_MS) / LOG_RATIO) + 1),
          );
    entry.buckets[bucket]++;
    entry.count++;
    entry.max = Math.max(entry.max, milliseconds);
  }

  measure<T>(name: string, fn: () => Promise<T>): Promise<T>;
  measure<T>(name: string, fn: () => T): T;
  measure<T>(name: string, fn: () => T | Promise<T>): T | Promise<T> {
    const start = performance.now();
    const done = () => this.recordDuration(name, performance.now() - start);
    let value: T | Promise<T>;
    try {
      value = fn();
    } catch (error) {
      done();
      throw error;
    }
    if (value && typeof (value as Promise<T>).then === "function")
      return Promise.resolve(value).finally(done);
    done();
    return value;
  }

  /**
   * The worst event-loop delay of the current window (at least the last 10 s), so a slow
   * request's log shows the lag around it rather than a stall from hours ago.
   */
  recentLoopMaxMs(): number {
    const recent = this.recentLoop;
    if (!recent?.count) return 0;
    const value = recent.max / 1e6;
    const now = performance.now();
    if (now - this.loopWindowAt >= LOOP_WINDOW_MS) {
      recent.reset();
      this.loopWindowAt = now;
    }
    return value;
  }

  /**
   * The same process-wide window without starting a new one, so a reader here never shortens
   * what `recentLoopMaxMs` reports. Its age is unrelated to any single request.
   */
  recentLoopWindow(): { maxMs: number; ageMs: number } | undefined {
    const recent = this.recentLoop;
    if (!recent?.count) return undefined;
    return { maxMs: recent.max / 1e6, ageMs: Math.max(0, performance.now() - this.loopWindowAt) };
  }

  /** Shared process monitor, enabled only while a host server owns it. */
  start() {
    if (this.users++ === 0) {
      this.loop = monitorEventLoopDelay({ resolution: 20 });
      this.loop.enable();
      // A separate windowed histogram: resetting it never touches the cumulative one.
      this.recentLoop = monitorEventLoopDelay({ resolution: 20 });
      this.recentLoop.enable();
      this.loopWindowAt = performance.now();
    }
  }

  close() {
    if (this.users > 0 && --this.users === 0) {
      this.loop?.disable();
      this.loop = undefined;
      this.recentLoop?.disable();
      this.recentLoop = undefined;
    }
  }

  snapshot() {
    const metrics = [...this.series]
      .filter(([, entry]) => entry.count)
      .map(([name, entry]) => {
        const percentile = (p: number) => {
          const rank = Math.ceil(entry.count * p);
          let count = 0;
          for (let i = 0; i < BUCKETS; i++) {
            count += entry.buckets[i];
            if (count >= rank)
              return i === 0
                ? 0
                : i === BUCKETS - 1
                  ? entry.max
                  : Math.min(entry.max, MIN_MS * RATIO ** (i - 1));
          }
          return entry.max;
        };
        return {
          name,
          count: entry.count,
          p50: percentile(0.5),
          p95: percentile(0.95),
          p99: percentile(0.99),
          max: entry.max,
        };
      });
    const loop = this.loop;
    return {
      unit: "milliseconds",
      scope: "node-process",
      window: "cumulative",
      histogram: {
        relativeError: 0.05,
        minimumMs: MIN_MS,
        overflowAboveMs: MIN_MS * RATIO ** (BUCKETS - 3),
      },
      limits: {
        maxMetrics: MAX_METRICS,
        registeredMetrics: this.series.size,
        histogramBytes: this.series.size * BUCKETS * Float64Array.BYTES_PER_ELEMENT,
      },
      metrics,
      eventLoop: {
        resolutionMs: 20,
        count: loop?.count ?? 0,
        p50: loop?.count ? loop.percentile(50) / 1e6 : 0,
        p95: loop?.count ? loop.percentile(95) / 1e6 : 0,
        p99: loop?.count ? loop.percentile(99) / 1e6 : 0,
        max: loop?.count ? loop.max / 1e6 : 0,
      },
    };
  }
}

/** HTTP group scope only; unscoped/multi-group MCP requests are `mcp.all`.
 * The body is never inspected or consumed by metrics instrumentation.
 */
export function mcpMetricName(route: string): string | undefined {
  if (!/^\/mcp(?:[/?]|$)/.test(route)) return undefined;
  try {
    const url = new URL(route, "http://localhost");
    const group = url.pathname === "/mcp" ? url.searchParams.get("scope") : url.pathname.slice(5);
    return group === null
      ? "mcp.all"
      : ["conversation", "runtime-logs", "social"].includes(group)
        ? `mcp.${group}`
        : "mcp.other";
  } catch {
    return "mcp.other";
  }
}

// RPC_METHOD_NAMES is a code-owned allowlist, never learned from requests.
const RPC_METHOD_NAMES: readonly string[] = [
  "approvals.decide",
  "approvals.decisions",
  "approvals.list",
  "approvals.mirror",
  "appearance.backgroundSuggestions",
  "appearance.jobs.start",
  "appearance.jobs.list",
  "appearance.jobs.result",
  "appearance.jobs.cancel",
  "appearance.jobs.dismiss",
  "diagnostics.logs.read",
  "ollama.status",
  "ollama.start",
  "ollama.pull.start",
  "ollama.pull.cancel",
  "ollama.port.set",
  "ollama.opencode.save",
  "assistant.builder.interview",
  "assistant.builder.avatarGenerate",
  "assistant.builder.avatarRead",
  "decisionModels.sources.list",
  "liveStream.status",
  "liveStream.start",
  "liveStream.stop",
  "liveStream.demo",
  "liveStream.report",
  "liveStream.obsSetup",
  "liveStream.obsStream",
  "liveStream.obsCredentials",
  "liveStream.eulerKey",
  "liveStream.live.accounts",
  "liveStream.live.status",
  "liveStream.live.start",
  "liveStream.live.stop",
  "decisionModels.sources.add",
  "decisionModels.sources.update",
  "decisionModels.sources.remove",
  "decisionModels.sources.test",
  "decisionModels.sources.evaluate",
  "decisionModels.discovery.scan",
  "decisionModels.discovery.cancel",
  "decisionModels.discovery.results",
  "decisionModels.discovery.settings.get",
  "decisionModels.discovery.settings.set",
  "decisionModels.manual.verify",
  "decisionModels.firstRun.get",
  "decisionModels.firstRun.set",
  "decisionModels.local.hardware",
  "decisionModels.local.recommend",
  "decisionModels.local.plan",
  "decisionModels.local.install",
  "decisionModels.local.installStart",
  "decisionModels.local.installProgress",
  "decisionModels.local.cancelInstall",
  "decisionModels.local.start",
  "decisionModels.local.stop",
  "decisionModels.local.uninstall",
  "decisionModels.local.status",
  "decisionModels.routing.get",
  "decisionModels.routing.set",
  "decisionModels.catalog.get",
  "decisionModels.decide",
  "decision.assist",
  "secrets.input.list",
  "secrets.owner.list",
  "assistant.request",
  "assistant.ownerActive",
  "desktop.request",
  "desktop.helper.request",
  "native.services.assistant.presence.get",
  "native.services.assistant.presence.set",
  "native.services.assistant.delegation.publicKey",
  "native.services.assistant.delegation.origin",
  "native.services.assistant.delegation.nativeChallenge",
  "native.services.assistant.delegation.attest",
  "native.services.assistant.delegation.issue",
  "native.services.assistant.delegation.issue.status",
  "native.services.assistant.delegation.challenge",
  "native.services.assistant.delegation.call",
  "native.services.assistant.delegation.revoke",
  "native.services.assistant.observations.ingest",
  "native.services.assistant.visibility.epoch",
  "native.services.assistant.visibility.revoke",
  "native.services.assistant.visibility.reopen",
  "native.services.assistant.notification.authorize",
  "native.services.assistant.workspace.authorize",
  "native.services.assistant.browser.panel",
  "native.services.assistant.background.execute",
  "devices.control.status",
  "devices.control.claim",
  "devices.control.release",
  "devices.control.renew",
  "devices.inspect",
  "native.services.desktop.status",
  "native.services.desktop.status.wait",
  "native.services.desktop.stop",
  "attachments.claim",
  "attachments.claims",
  "attachments.read",
  "attachments.release",
  "attachments.status",
  "attachments.upload",
  "automations.decide",
  "automations.delete",
  "automations.list",
  "automations.preview",
  "automations.propose",
  "automations.runNow",
  "automations.runs",
  "automations.stopRun",
  "automations.save",
  "browser.annotation.cancel",
  "browser.annotation.clear",
  "browser.annotation.hover",
  "browser.annotation.read",
  "browser.annotation.select",
  "browser.annotation.start",
  "browser.appearance",
  "browser.claim",
  "browser.close",
  "browser.dialog",
  "browser.frame",
  "browser.input",
  "browser.open",
  "browser.recording.start",
  "browser.recording.status",
  "browser.recording.stop",
  "browser.release",
  "browser.resize",
  "browser.setup",
  "browser.status",
  "commands.dispatch",
  "commands.status",
  "conversation.access.issue",
  "conversation.bridge.describe",
  "conversation.desktop.authorize",
  "conversation.desktop.finish",
  "conversation.desktop.take",
  "conversation.tools.call",
  "devices.preview.impact",
  "devices.preview.mobile.start",
  "devices.preview.mobile.status",
  "devices.revokeOther",
  "devices.paired",
  "history.import.cancel",
  "history.import.commit",
  "history.import.preview",
  "history.import.status",
  "host.access.read",
  "preferences.desktop.patch",
  "preferences.desktop.read",
  "preferences.desktop.status",
  "preferences.desktop.template.read",
  "projects.organization.patch",
  "projects.organization.read",
  "projects.organization.status",
  "providerDefaults.get",
  "providerDefaults.save",
  "providers.acp.patchMetadata",
  "providers.center.read",
  "providers.desktop.patch",
  "providers.desktop.quota.refresh",
  "providers.desktop.read",
  "providers.desktop.status",
  "pullRequests.link",
  "pullRequests.linked",
  "pullRequests.unlink",
  "pullRequests.snapshot",
  "pullRequests.forBranch",
  "pullRequests.detail",
  "pullRequests.activity",
  "pullRequests.threadComments",
  "pullRequests.diff",
  "pullRequests.checkLog",
  "pullRequests.checksRerun",
  "pullRequests.filesViewed",
  "pullRequests.setFilesViewed",
  "pullRequests.action",
  "pullRequests.comment",
  "pullRequests.resolveThread",
  "pullRequests.reaction",
  "pullRequests.reviewers",
  "pullRequests.labels",
  "pullRequests.review.draft.get",
  "pullRequests.review.draft.set",
  "pullRequests.review.draft.discard",
  "pullRequests.review.submit",
  "pullRequests.links",
  "pullRequests.linkSet",
  "pullRequests.linkRemove",
  "pullRequests.watchSet",
  "pullRequests.quota",
  // One poll tick: fingerprints plus the rereads they cause.
  "pullRequests.sweep",
  "push.register",
  "push.test",
  "push.unregister",
  "sessions.contextual.preview",
  "shell.setProfileReviewed",
  "ssh.workspace.approve",
  "ssh.workspace.catalog.read",
  "ssh.workspace.close.approve",
  "ssh.workspace.close.review",
  "ssh.workspace.review",
  "ssh.workspace.status",
  "terminals.pty.desktop.attach",
  "terminals.pty.desktop.close",
  "terminals.pty.desktop.create",
  "terminals.pty.desktop.detach",
  "terminals.pty.desktop.list",
  "terminals.pty.desktop.read",
  "terminals.pty.desktop.resize",
  "terminals.pty.desktop.status",
  "terminals.pty.desktop.write",
  "usage.cost.read",
  "usage.planShare.read",
  "usage.quotaHistory.import",
  "usage.quotaHistory.read",
  "usage.rows.read",
  "usage.ledger.query",
  "usage.turns.read",
  "orchestration.runs.load",
  "orchestration.runs.save",
  "worktrees.sessions",
  "sessions.import",
  "sessions.importKeys",
  "usage.limits.read",
  "usage.sessions.read",
  "worktrees.removal.approve",
  "worktrees.removal.review",
  "worktrees.removal.status",
  "crews.accept",
  "crews.active.list",
  "crews.agent.delete",
  "crews.agent.group.update",
  "crews.agent.save",
  "crews.answer",
  "crews.assign",
  "crews.delete",
  "crews.deleteRun",
  "crews.finish",
  "crews.get",
  "crews.inspect",
  "crews.list",
  "crews.member.ask",
  "crews.pause",
  "crews.request",
  "crews.resolve",
  "crews.respond",
  "crews.resume",
  "crews.save",
  "crews.schema",
  "crews.start",
  "crews.stop",
  "devServers.details",
  "devServers.kill",
  "devServers.linkTarget",
  "devServers.tunnelAccess",
  "devServers.setTunnelAccess",
  "devServers.list",
  "devServers.logs",
  "devServers.openExternal",
  "devServers.restart",
  "devServers.start",
  "devServers.stop",
  "devices.action",
  "devices.bindProofKey",
  "devices.boot",
  "devices.capture",
  "devices.list",
  "devices.preflight",
  "devices.preview",
  "devices.preview.status",
  "devices.recording.start",
  "devices.recording.status",
  "devices.recording.stop",
  "devices.sources.connect",
  "devices.sources.list",
  "devices.sources.remove",
  "devices.sources.save",
  "devices.stream",
  "devices.revokeSelf",
  "devices.setup",
  "devices.start",
  "devices.status",
  "devices.touch",
  "devices.stop",
  "environment.describe",
  "environment.persistence.recover",
  "environment.persistence.status",
  "events.read",
  "files.create",
  "files.index",
  "files.list",
  "files.read",
  "files.search",
  "files.searchContent",
  "files.write",
  "generic_acp_cancel_install",
  "generic_acp_install",
  "generic_acp_list",
  "generic_acp_registry",
  "generic_acp_remove",
  "generic_acp_save",
  "git.action",
  "git.branches",
  "git.createBranch",
  "git.diff",
  "git.fileDiff",
  "git.generateText",
  "git.index",
  "git.switch",
  "git.worktreeCreate",
  "git.worktrees",
  "epics.approve",
  "epics.cancel",
  "epics.create",
  "epics.delete",
  "epics.finalReview.recheck",
  "epics.list",
  "epics.replan",
  "epics.update",
  "handoff_history_read",
  "handoff_history_save",
  "host.settings.get",
  "host.settings.save",
  "bykit.update.check",
  "bykit.update.install",
  "inbox.list",
  "inbox.provider.request",
  "inbox.provider.result",
  "inbox.provider.status",
  "machine.changes",
  "mcp.hub.loading.get",
  "mcp.hub.loading.set",
  "mcp.oauth.signOut",
  "mcp.oauth.start",
  "mcp.oauth.status",
  "mcp.tokens.create",
  "mcp.tokens.list",
  "mcp.tokens.revoke",
  "desktop.access.setEnabled",
  "desktop.access.status",
  "desktop.nearby.answer",
  "desktop.nearby.list",
  "mobile.access.disable",
  "mobile.access.enable",
  "mobile.access.status",
  "mobile.pairing.cancel",
  "mobile.pairing.create",
  "mobile.pairing.status",
  "modelRouting.catalogFacts",
  "modelRouting.get",
  "modelRouting.resolve",
  "modelRouting.save",
  "modelRouting.status",
  "models.list",
  "notes.delete",
  "notes.get",
  "notes.list",
  "notes.upsert",
  "projects.browse",
  "projects.clone",
  "projects.clone.progress",
  "projects.clone.start",
  "projects.clone.status",
  "projects.clone.cancel",
  "sessions.sideQuestion",
  "sessions.messageSuggestion",
  "sessions.sideThreads.read",
  "sessions.sideThreads.change",
  "sessions.subagentMessage",
  "projects.createDirectory",
  "projects.directory",
  "projects.icons",
  "projects.sessionLayout.apply",
  "projects.sessionLayout.read",
  "projects.list",
  "projects.open",
  "resources.read",
  "runtimeLogs.access.issue",
  "runtimeLogs.bridge.describe",
  "runtimeLogs.monitors.list",
  "runtimeLogs.monitors.start",
  "runtimeLogs.monitors.stop",
  "runtimeLogs.read",
  "runtimeLogs.sources",
  "runtimeLogs.terminals.append",
  "runtimeLogs.terminals.demand",
  "runtimeLogs.tools.call",
  "sessions.approvalGrants.list",
  "sessions.approvalGrants.revoke",
  "sessions.block",
  "sessions.inlineVisual",
  "sessions.mcpApp.callTool",
  "sessions.mcpApp.readResource",
  "sessions.mcpApp.modelContext",
  "sessions.workedTime",
  "sessions.delete",
  "sessions.desktopLive",
  "sessions.get",
  "sessions.list",
  "sessions.wait",
  "sessions.operator.end",
  "sessions.operator.get",
  "sessions.operator.prepare",
  "sessions.page",
  "sessions.queue.change",
  "sessions.queue.claim",
  "sessions.queue.finish",
  "sessions.queue.get",
  "sessions.queue.lease",
  "sessions.queue.release",
  "sessions.sync",
  "sessions.syncChunk",
  "sessions.update",
  "personal.accounts",
  "smartHome.everyday",
  "smartHome.remove",
  "smartHome.save",
  "smartHome.status",
  "smartHome.test",
  "webResearch.status",
  "shell.profiles",
  "shell.setProfile",
  "social.access.issue",
  "social.bridge.describe",
  "social.native.authority",
  "social.native.enroll",
  "social.native.register",
  "social.native.reset",
  "social.native.status",
  "social.tools.call",
  "sprints.archive",
  "sprints.complete",
  "sprints.create",
  "sprints.get",
  "sprints.epicContext",
  "sprints.ingest",
  "sprints.list",
  "sprints.plan",
  "sprints.report",
  "sprints.start",
  "sprints.update",
  "stewards.decline",
  "stewards.delete",
  "stewards.list",
  "stewards.runNow",
  "stewards.save",
  "string",
  "sync.pull",
  "sync.push",
  "tasks.delete",
  "tasks.events",
  "tasks.evaluation.save",
  "tasks.finishWithFindings",
  "tasks.helpers",
  "tasks.list",
  "tasks.move",
  "tasks.notes.read",
  "tasks.notes.resolve",
  "tasks.preflight",
  "tasks.reorder",
  "tasks.retarget",
  "tasks.review.recheck",
  "tasks.save",
  "tasks.snapshotWithCursor",
  "tasks.start",
  "terminals.close",
  "terminals.create",
  "terminals.interrupt",
  "terminals.list",
  "terminals.read",
  "terminals.resize",
  "terminals.write",
  "tunnels.credential",
  "tunnels.phones",
  "tunnels.start",
  "tunnels.status",
  "tunnels.stop",
  "voice.call.settings.get",
  "voice.call.desktopDefault",
  "voice.call.preferences.get",
  "voice.call.preferences.set",
  "voice.call.settings.set",
  "voice.clientSecret",
  "voice.cloud.setKey",
  "voice.cloud.status",
  "voice.cloud.transcribe",
  "voice.local.inspect",
  "voice.local.keepAlive",
  "voice.local.release",
  "voice.local.setup",
  "voice.local.setupStatus",
  "voice.local.speak",
  "voice.local.speechCancel",
  "voice.local.speechNext",
  "voice.local.start",
  "voice.local.start.inspect",
  "voice.local.start.worker",
  "voice.local.start.speech",
  "voice.local.transcribe",
  "voice.realtime.audio",
  "voice.realtime.end",
  "voice.realtime.interrupt",
  "voice.realtime.next",
  "voice.realtime.secret",
  "voice.realtime.start",
  "voice.realtime.text",
  "voice.tools.call",
  "voice.tools.list",
  "workspace.run",
  "native.activity.end",
  "native.activity.start",
  "native.buffers.update",
  "native.buffers.heartbeat",
  "native.buffers.retire",
  "native.buffers.reconcile",
  "native.delivery.epochs.open",
  "native.delivery.epochs.status",
  "native.delivery.epochs.compact",
  "native.delivery.epochs.close",
  "native.delivery.epochs.gap.resolve",
  "native.services.delivery.apply",
  "native.services.delivery.status",
  "native.services.delivery.ack",
  "native.services.delivery.result.read",
  "native.services.upload.begin",
  "native.services.upload.append",
  "native.services.upload.commit",
  "native.services.upload.status",
  "native.services.upload.cancel",
  "native.services.runtimeLogs.bridge.describe",
  "native.services.runtimeLogs.access.issue",
  "native.services.runtimeLogs.terminals.append",
  "native.services.runtimeLogs.terminals.demand",
  "native.services.conversation.bridge.describe",
  "native.services.conversation.access.issue",
  "native.services.conversation.desktop.take",
  "native.services.conversation.desktop.finish",
  "native.services.conversation.desktop.authorize",
  "native.services.social.bridge.describe",
  "native.services.social.access.issue",
  "native.services.social.native.status",
  "native.services.social.native.enroll",
  "native.services.social.native.register",
  "native.services.social.native.authority",
  "native.services.social.native.reset",
  "native.services.workspace.format",
  "native.rewind.ack",
  "native.rewind.apply",
  "native.rewind.plan",
  "native.rewind.prepare",
  "native.rewind.lookup",
  "native.rewind.cancelPreparation",
  "native.rewind.status",
  "native.turn.begin",
  "native.turn.end",
  "projects.workspacePolicy.get",
  "projects.workspacePolicy.update",
  "sessions.files.revert",
  "sessions.files.revertPlan",
  "sessions.managedTurn.begin",
  "sessions.managedTurn.end",
  "sessions.managedTurn.status",
  "sessions.rewind.apply",
  "sessions.rewind.plan",
  "sessions.rewind.status",
  "sessions.rewind.undo",
  "workspaces.activities.list",
  "workspaces.activities.start",
  "workspaces.activities.stop",
  "workspaces.bootstrap.cancel",
  "workspaces.bootstrap.prepare",
  "workspaces.bootstrap.status",
  "workspaces.cleanup.apply",
  "workspaces.cleanup.plan",
  "workspaces.cleanup.status",
  "workspaces.close",
  "workspaces.delivery.merge",
  "workspaces.delivery.publish",
  "workspaces.delivery.publish.abandon",
  "workspaces.delivery.review",
  "workspaces.exactGitRewind.get",
  "workspaces.exactGitRewind.set",
  "composerDrafts.clear",
  "assistantDrafts.backups.list",
  "assistantDrafts.backups.read",
  "assistantDrafts.backups.save",
  "composerDrafts.list",
  "composerDrafts.set",
  "import.desktop.status",
  "notes.images.discard",
  "notes.images.read",
  "notes.images.save",
  "notes.search",
  "editorDrafts.clear",
  "editorDrafts.hide",
  "editorDrafts.inventory",
  "editorDrafts.put",
  "editorDrafts.read",
  "harness.command",
  "projects.rebase",
  "queues.attachmentIds",
  "sessions.deletedIds",
  "sessions.feed",
  "sessions.search",
  "sessions.searchContent",
  "sessionReminders.clear",
  "sessionReminders.list",
  "sessionReminders.set",
  "sessionReminders.takeDue",
  "workspaces.featureClaims.acquire",
  "workspaces.featureClaims.list",
  "workspaces.featureClaims.release",
  "workspaces.finish",
  "workspaces.get",
  "workspaces.list",
  "workspaces.pin",
  "workspaces.prepare",
  "workspaces.prepare.cancel",
  "workspaces.prepare.status",
  "workspaces.renameBranch",
  "workspaces.resume",
  "workspaces.storage.status",
  "work.compose",
  "work.forSession",
];
// The parts of one `sessions.desktopLive` heartbeat, so a slow part is visible on its own.
const DESKTOP_LIVE_PART_NAMES: readonly string[] = ["desktopLive.inbox"];
export const perfMetrics = new PerfMetrics([
  ...RPC_METHOD_NAMES,
  ...DESKTOP_LIVE_PART_NAMES,
  // How often a heartbeat part answered its "no news" fallback instead of the store's answer.
  ...[...DESKTOP_LIVE_PART_NAMES, "desktopLive.hostPush"].map((name) => `${name}.fallback`),
  // One spoken request: from the end of speech to the first sound of its result.
  ...["ask", "firstStep", "step", "work", "tell", "reply"].map((name) => `voice.stage.${name}`),
  "mcp.all",
  "mcp.conversation",
  "mcp.runtime-logs",
  "mcp.social",
  "mcp.other",
  "mcp.ext.request",
  "mcp.ext.start",
  "mcp.ext.idleStop",
]);
export const measure = perfMetrics.measure.bind(perfMetrics);
export const recordDuration = perfMetrics.recordDuration.bind(perfMetrics);
