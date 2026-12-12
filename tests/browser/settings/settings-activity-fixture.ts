/**
 * Synthetic Today / active-time data for Settings > Account (`?activity=1`). Never reaches the
 * owner's host, logs or provider accounts. Returns undefined for commands it does not own.
 */
export function activityFixture(command: string, args: Record<string, unknown>): unknown {
  if (new URLSearchParams(location.search).get("activity") !== "1") return undefined;
  const hour = 3_600_000;
  const now = Date.now();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const start = Math.max(midnight.getTime(), now - 9 * hour);
  const machine = {
    id: "fixture-local",
    name: "This computer",
    localHost: true,
    endpoint: "http://127.0.0.1:9999",
    environmentId: "fixture-local",
  };
  if (command === "local_host_connect") return machine;
  if (command === "remote_machines") return [machine];
  if (
    command === "remote_request" &&
    args.method === "usage.ledger.query" &&
    new URLSearchParams(location.search).has("ledger")
  ) {
    const providers = ["claude", "codex", "antigravity", "grok", "opencode", "pi"];
    const rollups = Array.from({ length: 24 }, (_, index) => {
      const provider = providers[index % providers.length]!;
      const slot = Math.floor((now - (index + 1) * 25 * hour) / 900000) * 900;
      return {
        slot,
        provider,
        model:
          provider === "claude"
            ? "claude-opus-5-5"
            : provider === "codex"
              ? "gpt-5.5"
              : provider + "-local",
        accountId: "default",
        accountLabel: "Default account",
        accountKind: "personal",
        actorKind: "main",
        project: [
          "/fixture/mobile",
          "/fixture/web",
          "/fixture/admin",
          "/fixture/api",
          "/fixture/docs",
        ][index % 5],
        durationMs: (index + 1) * 120000,
        turns: 1,
        meteredTurns: 1,
        input: 15000 * (index + 1),
        output: 3000,
        cacheRead: 5000,
        cacheWrite5m: 0,
        cacheWrite1h: 0,
      };
    });
    const sessions =
      (args.params as { includeSessions?: boolean })?.includeSessions === false
        ? []
        : rollups.map((row, index) => ({
            ...row,
            sessionId: "s" + index,
            title:
              index === 0
                ? "a1245b67-c097-4321-9fa1-012345678901"
                : "Review changes " + (index + 1),
            startedAt: row.slot * 1000,
            lastActivityAt: row.slot * 1000 + row.durationMs,
            timedTurns: 1,
            parentSessionId: null,
            subagentLabel: null,
          }));
    return {
      rollups,
      sessions,
      sinceMs: 0,
      untilMs: now,
      sampledAt: now,
      environmentId: machine.environmentId,
      coverage: {
        retentionDays: 90,
        lastIndexedAt: now,
        truncatedSessions: false,
        truncatedRollups: false,
      },
    };
  }
  if (command === "remote_request" && args.method === "activity.summary") {
    const last7Days = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(now - (6 - index) * 24 * hour);
      const pad = (value: number) => String(value).padStart(2, "0");
      return {
        date: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
        minutes: [45, 120, 0, 210, 95, 160, 101][index]!,
      };
    });
    return { today: 101, week: 466, month: 1_240, year: 8_310, last7Days };
  }
  if (command === "remote_request" && args.method === "usage.turns.read") {
    const projects = [
      ["/fixture/upstream", "Backend performance", 4.1],
      ["/fixture/upstream", "Session detail card", 1.6],
      ["/fixture/sample-website", "Landing copy", 0.4],
      ["/fixture/accounts-admin", "Admin roles", 0.9],
      ["/fixture/mobile", "Push setup", 0.25],
    ] as const;
    return {
      truncated: false,
      turns: projects.map(([project, title, hours], index) => ({
        sessionId: `fixture-session-${index}`,
        title,
        project,
        provider: index % 2 ? "codex" : "claude",
        accountId: null,
        model: index % 2 ? "gpt-5.5" : "claude-opus-5-5",
        startedAt: start + index * 20 * 60_000,
        durationMs: hours * hour,
        inputTokens: 120_000 * (index + 1),
        outputTokens: 18_000 * (index + 1),
        cacheReadTokens: 900_000,
        cacheWriteTokens: 0,
      })),
    };
  }
  if (command === "provider_usage_report")
    return {
      found: true,
      filesScanned: 1,
      rows: ["/fixture/upstream", "/fixture/sample-website", "/fixture/accounts-admin"].map(
        (project, index) => ({
          slot: Math.floor((start + index * 30 * 60_000) / 1000),
          model: args.provider === "codex" ? "gpt-5.5" : "claude-opus-5-5",
          project,
          input: 400_000 / (index + 1),
          cacheRead: 2_000_000 / (index + 1),
          cacheWrite5m: 0,
          cacheWrite1h: 0,
          output: 60_000 / (index + 1),
        }),
      ),
    };
  return undefined;
}
