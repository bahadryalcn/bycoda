import { posix, win32 } from "node:path";
import { z } from "zod";
import { workFolderKey } from "../domains/projects/work-visibility";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import type { HostStore } from "../store";
import type { ConversationDesktopRelay } from "./conversation-desktop-relay";

const PAGE_SIZE = 100;
const localFolder = (cwd: string) => posix.isAbsolute(cwd) || win32.isAbsolute(cwd);
const pageSchema = z.strictObject({
  coverage: z.literal("visible-desktop-projects"),
  environmentId: z.string(),
  items: z
    .array(
      z.strictObject({
        cwd: z.string().min(1).refine(localFolder),
        name: z.string().min(1),
      }),
    )
    .max(PAGE_SIZE),
  total: z.number().int().nonnegative(),
  nextOffset: z.number().int().positive().nullable(),
});
const unreachable = () =>
  new Error(
    "Project is not reachable. It must be listed by the desktop on this Host and unlocked.",
  );

export function conversationVisibleProjects(
  store: Pick<HostStore, "environmentId" | "project" | "projects" | "mergedFolderProtected">,
  desktop: Pick<ConversationDesktopRelay, "call">,
  principal: RuntimeLogPrincipal,
  sourceCwd: string,
  authorized: () => Promise<boolean>,
) {
  const checkAuthority = async () => {
    if (!(await authorized())) throw new Error("Conversation authority revoked.");
  };
  async function* visiblePages() {
    const deadline = AbortSignal.timeout(10_000);
    let previousTotal: number | undefined;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      await checkAuthority();
      let reply: unknown;
      try {
        // Native finishes the reply through Host delivery, which needs the database writer.
        // Callers must obtain visibility before entering their write scope.
        reply = await desktop.call(
          "organization.visibleProjects",
          { sessionId: principal.sessionId, offset, limit: PAGE_SIZE },
          sourceCwd,
          principal,
          authorized,
          undefined,
          deadline,
        );
      } catch {
        await checkAuthority();
        if (deadline.aborted)
          throw new Error("Desktop project visibility timed out. Retry the read.");
        throw new Error(
          "Project visibility is unavailable. Open the updated desktop on this Host and retry.",
        );
      }
      await checkAuthority();
      const parsed = pageSchema.safeParse(reply);
      if (!parsed.success || parsed.data.environmentId !== store.environmentId)
        throw new Error("The desktop returned an invalid project visibility page.");
      const { items, total, nextOffset } = parsed.data;
      if (
        (previousTotal !== undefined && total !== previousTotal) ||
        items.length !== Math.max(0, Math.min(PAGE_SIZE, total - offset)) ||
        nextOffset !== (offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null)
      )
        throw new Error(
          "The desktop project visibility page changed or is invalid. Retry the read.",
        );
      yield items;
      if (nextOffset === null) return;
      previousTotal = total;
    }
  }

  return {
    async list(offset: number, limit: number) {
      const registered = await store.projects();
      const visible = new Map<string, string>();
      for await (const page of visiblePages()) {
        for (const { cwd, name } of page) visible.set(workFolderKey(cwd), name);
      }
      const projects = registered.flatMap(({ id, cwd }) => {
        const name = localFolder(cwd) ? visible.get(workFolderKey(cwd)) : undefined;
        return name === undefined || store.mergedFolderProtected({ id, cwd })
          ? []
          : [{ projectId: id, name, cwd }];
      });
      return {
        items: projects.slice(offset, offset + limit),
        total: projects.length,
        nextOffset: offset + limit < projects.length ? offset + limit : null,
      };
    },
    async require(projectId: string) {
      if (projectId === principal.projectId) return;
      const project = await store.project(projectId).catch(() => undefined);
      if (!project || !localFolder(project.cwd)) throw unreachable();
      const key = workFolderKey(project.cwd);
      for await (const page of visiblePages()) {
        if (!page.some(({ cwd }) => workFolderKey(cwd) === key)) continue;
        const current = await store.project(projectId).catch(() => undefined);
        if (!current || workFolderKey(current.cwd) !== key || store.mergedFolderProtected(current))
          throw unreachable();
        return current;
      }
      throw unreachable();
    },
  };
}
