import { realpath } from "node:fs/promises";
import { MCP_GROUPS, type McpGroup } from "../mcp-tokens";
import type { McpHttpOptions } from "../mcp-http";
import type { McpGrantScope } from "./grant-scope";

/**
 * Built-in group attachment evidence: the session tool lists the Host answered. The observed
 * time stays apart from whether the grant is still attached when Settings reads it.
 */
export class BuiltInMcpSessions {
  private readonly observations = new Map<
    string,
    { projectId: string; groups: Map<McpGroup, { token?: string; verifiedAt: number }> }
  >();

  constructor(
    private readonly options: Pick<McpHttpOptions, "store">,
    private readonly scope: McpGrantScope,
    private readonly now: () => number,
  ) {}

  observe(
    group: McpGroup,
    principal: { kind: string; sessionId?: string; projectId?: string } | undefined,
    token: string,
  ) {
    if (principal?.kind !== "session" || !principal.sessionId || !principal.projectId) return;
    const { sessionId, projectId } = principal;
    const known = this.observations.get(sessionId);
    const groups = known?.projectId === projectId ? known.groups : new Map();
    groups.set(group, { token, verifiedAt: this.now() });
    this.observations.delete(sessionId);
    this.observations.set(sessionId, { projectId, groups });
    if (this.observations.size > 256)
      this.observations.delete(this.observations.keys().next().value!);
  }

  async list(cwd?: string) {
    const sessions = [];
    // A project ID resolves to the stored path and a local request to its real path; compare both resolved.
    const canonical = (directory: string) => realpath(directory).catch(() => directory);
    const wanted = cwd ? await canonical(cwd) : undefined;
    for (const [sessionId, observation] of [...this.observations].reverse()) {
      const { projectId, groups } = observation;
      if (wanted) {
        const project = await this.options.store.project(projectId).catch(() => undefined);
        if (!project || (await canonical(project.cwd)) !== wanted) continue;
      }
      const session = await this.options.store.session(sessionId).catch(() => undefined);
      if (!session || session.projectId !== projectId) continue;
      sessions.push({
        id: sessionId,
        title: session.session.title,
        groups: await Promise.all(
          MCP_GROUPS.map(async (group) => {
            const seen = groups.get(group);
            const principal = seen?.token
              ? (await this.scope.identity(seen.token, group))?.principal
              : undefined;
            const attached =
              principal?.sessionId === sessionId && principal.projectId === projectId;
            if (seen && !attached) delete seen.token;
            return {
              group,
              attached,
              verifiedAt: seen?.verifiedAt ?? null,
            };
          }),
        ),
      });
      if (sessions.length >= 16) break;
    }
    return sessions;
  }
}
