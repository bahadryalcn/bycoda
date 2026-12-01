import * as dto from "../../../src/shared/model/host-contracts/notes";
import { assertDomainAuthority, HostDomainOutcomeError, type HostDomainContext } from "../context";
import { PROJECTLESS_PROJECT_ID } from "../../../src/shared/model/host-contracts/projectless-sessions";
import {
  createWorkAccess,
  requireWorkVisibility,
  visibleWorkProject,
  workFolderKey,
  type WorkAccess,
  type WorkVisibility,
  type WorkVisibilityLoader,
} from "../projects/work-visibility";

export interface HostNotesServicePorts {
  visibility?: WorkVisibilityLoader;
  session(id: string): Promise<{ projectId: string; session: { id: string } }>;
  project(id: string): Promise<{ cwd: string }>;
  notes: {
    list(
      cwd?: string,
      sessionId?: string,
      offset?: number,
      scope?: WorkVisibility,
    ): Promise<dto.HostNotesList>;
    get(id: unknown): Promise<dto.HostNote | null>;
    /** Only chats that still exist; `folders` are the private ones of a projectless chat. */
    sources(
      ids: readonly string[],
    ): Promise<Map<string, { projectId: string; folders?: string[] }>>;
    save(
      note: unknown,
      expectedUpdatedAt: unknown,
      cwd: undefined,
      authorize: () => Promise<boolean>,
    ): Promise<dto.HostNote>;
    delete(
      id: unknown,
      expectedUpdatedAt: unknown,
      cwd: undefined,
      authorize: () => Promise<boolean>,
    ): Promise<{ deleted: boolean }>;
  };
}
type Options = { legacy?: boolean };
type NoteLink = { sourceCwd?: string; sourceSessionId?: string };
export function createHostNotesService(ports: HostNotesServicePorts) {
  const authorize = (context: HostDomainContext, check: () => Promise<void>) => async () => {
    await assertDomainAuthority(context);
    await check();
    return true;
  };
  /** `HostNotes.list` applies the same rule in SQL. */
  async function noteVisible(scope: WorkVisibility | undefined, note: NoteLink) {
    if (!scope) return true;
    const cwd = note.sourceCwd?.trim();
    const sessionId = note.sourceSessionId?.trim();
    const inFolder = !cwd || scope.folders.has(workFolderKey(cwd));
    if (!sessionId) return inFolder;
    const source = (await ports.notes.sources([sessionId])).get(sessionId);
    // A deleted chat no longer names a project; only a folder can place its note.
    if (!source) return !!cwd && inFolder;
    if (source.projectId === PROJECTLESS_PROJECT_ID)
      return inFolder || !!source.folders?.includes(cwd);
    return inFolder && scope.projectIds.has(source.projectId);
  }
  /** Makes a read depend on the projects of the notes it returns. */
  async function retainNotes(
    access: WorkAccess,
    context: HostDomainContext,
    notes: readonly NoteLink[],
  ) {
    const { scope } = access;
    if (!scope) return;
    const ids = [...new Set(notes.flatMap(({ sourceSessionId }) => sourceSessionId || []))];
    const sources = await ports.notes.sources(ids);
    access.touch(
      [...sources.values()].flatMap(({ projectId }) =>
        projectId === PROJECTLESS_PROJECT_ID ? [] : [projectId],
      ),
      notes.flatMap(({ sourceCwd }) =>
        sourceCwd && scope.folders.has(workFolderKey(sourceCwd)) ? [sourceCwd] : [],
      ),
    );
    context.retainResultAuthority?.(access.retained);
  }
  async function sessionScope(
    params: { sessionId?: string; projectId?: string },
    scope: WorkVisibility | undefined,
  ) {
    if (params.projectId !== undefined)
      requireWorkVisibility(visibleWorkProject(scope, params.projectId));
    if (params.sessionId === undefined) return undefined;
    const session = await ports.session(params.sessionId);
    requireWorkVisibility(
      session.projectId === PROJECTLESS_PROJECT_ID || visibleWorkProject(scope, session.projectId),
    );
    if (params.projectId !== undefined && session.projectId !== params.projectId)
      throw new Error("Session belongs to another project.");
    return session;
  }
  return {
    async list(
      raw: unknown,
      context: HostDomainContext,
      options: Options = {},
    ): Promise<dto.HostNotesList> {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? dto.NotesListParamsSchema.strip() : dto.NotesListParamsSchema
      ).parse(raw);
      const access = createWorkAccess(ports.visibility, context);
      const scope = await access.admit();
      const session = await sessionScope(params, scope);
      const cwd =
        !session && params.projectId !== undefined
          ? (await ports.project(params.projectId)).cwd
          : undefined;
      await assertDomainAuthority(context);
      const read = (visible: WorkVisibility | undefined) =>
        ports.notes.list(cwd, session?.session.id, params.offset, visible);
      let result = await read(scope);
      const latest = await access.latest();
      // Something was excluded during the read: page again without it.
      if (
        scope &&
        latest &&
        (latest.projectIds.size < scope.projectIds.size || latest.folders.size < scope.folders.size)
      )
        result = await read(latest);
      await retainNotes(access, context, result.notes);
      await assertDomainAuthority(context);
      return result;
    },
    async get(
      raw: unknown,
      context: HostDomainContext,
      options: Options = {},
    ): Promise<dto.HostNote | null> {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? dto.NotesGetParamsSchema.strip() : dto.NotesGetParamsSchema
      ).parse(raw);
      const access = createWorkAccess(ports.visibility, context);
      const session = await sessionScope(params, await access.admit());
      await assertDomainAuthority(context);
      const result = await ports.notes.get(params.id);
      await assertDomainAuthority(context);
      if (result && !(await noteVisible(await access.latest(), result))) return null;
      if (result) await retainNotes(access, context, [result]);
      if (session && result && result.sourceSessionId !== session.session.id)
        throw new Error("Note belongs to another session.");
      return result;
    },
    async upsert(
      raw: unknown,
      context: HostDomainContext,
      options: Options = {},
    ): Promise<dto.HostNote> {
      await assertDomainAuthority(context);
      const schema = options.legacy
        ? dto.NotesUpsertParamsSchema.extend({ note: dto.HostNoteUpsertSchema.strip() }).strip()
        : dto.NotesUpsertParamsSchema;
      const params = schema.parse(raw);
      const access = createWorkAccess(ports.visibility, context);
      const scope = await access.admit();
      const existing = scope ? await ports.notes.get(params.note.id) : null;
      const check = async (visible: WorkVisibility | undefined) => {
        requireWorkVisibility(
          (!existing || (await noteVisible(visible, existing))) &&
            (await noteVisible(visible, params.note)),
        );
      };
      await check(scope);
      const result = await ports.notes.save(
        params.note,
        params.expectedUpdatedAt,
        undefined,
        authorize(context, async () => check(await access.latest())),
      );
      await assertDomainAuthority(context);
      return result;
    },
    async delete(
      raw: unknown,
      context: HostDomainContext,
      options: Options = {},
    ): Promise<{ deleted: true }> {
      await assertDomainAuthority(context);
      const params = (
        options.legacy ? dto.NotesDeleteParamsSchema.strip() : dto.NotesDeleteParamsSchema
      ).parse(raw);
      const access = createWorkAccess(ports.visibility, context);
      const scope = await access.admit();
      const existing = scope ? await ports.notes.get(params.id) : null;
      const check = async (visible: WorkVisibility | undefined) =>
        requireWorkVisibility(!existing || (await noteVisible(visible, existing)));
      await check(scope);
      let result;
      try {
        result = await ports.notes.delete(
          params.id,
          params.expectedUpdatedAt,
          undefined,
          authorize(context, async () => check(await access.latest())),
        );
      } catch (cause) {
        if (
          cause instanceof Error &&
          "code" in cause &&
          cause.code === "NOTES_DELETE_NOTIFICATION_FAILED" &&
          "committed" in cause &&
          cause.committed === true
        ) {
          throw new HostDomainOutcomeError(
            "The note was deleted, but its update notification failed. Refresh before continuing.",
            "accepted",
            { cause },
          );
        }
        throw cause;
      }
      await assertDomainAuthority(context);
      return dto.NotesDeleteResultSchema.parse(result);
    },
  };
}
