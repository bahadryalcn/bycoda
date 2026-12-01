import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { OriginPlace } from "../../src/features/sessions/model/originPlace";
import {
  BranchCommandSchema,
  type BranchCommand,
} from "../../src/shared/model/host-contracts/session-branch";
import type { CommandReceipt } from "../../src/shared/model/host-contracts/session-commands";
import { HostDomainAuthorizationError, HostDomainRefusalError } from "../domains/context";
import type { HostEngine, ManagedTurnHistoryAdapter } from "../engine";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import type { PreparedWorkspaces } from "../managed/prepared-workspaces";
import { assertHostProviderAccount, isProfileProvider } from "../providers/provider-accounts";
import type { HostStore } from "../store";
import { RequestAuthorizationError } from "../store-db";
import { branchChanged, branchedSession, branchHistory, branchSettings } from "./branch-transcript";
import { isProjectlessScope } from "./projectless-scope";

export interface BranchPorts {
  store: HostStore;
  engine: Pick<HostEngine, "command">;
  workspaces: Pick<
    ManagedTurnHistoryAdapter,
    "workspaceForSession" | "prepareContextualWorkspace"
  > &
    Pick<PreparedWorkspaces, "releasePrepared">;
  /** Throws when the caller may no longer act. */
  authorize(): Promise<void>;
}

type Destination =
  | { kind: "managed"; workspaceId: string }
  | { kind: "shared" | "project"; projectCwd: string; cwd: string }
  | { kind: "projectless"; cwd: string };

/** The shared folder needs no note: the history describes its files. */
const PLACES: Partial<Record<Destination["kind"], OriginPlace>> = {
  managed: "newWorktree",
  project: "projectFolder",
};

/** Stable, so a retry after a crash finds the workspace it already prepared. */
const branchSessionId = (command: BranchCommand) =>
  createHash("sha256").update(`branch-session:${command.commandId}`).digest("hex").slice(0, 32);

const sourceFolder = (source: HostSession) => source.session.worktreeCwd ?? source.session.cwd;
/** What the destination was chosen from. It may not change before the branch is written. */
const placeOf = (source: HostSession) =>
  JSON.stringify([source.projectId, source.session.workspaceId, sourceFolder(source)]);
const accountOf = ({ session }: HostSession) =>
  JSON.stringify([session.harness, session.providerAccountId]);

/** Otherwise the new chat would only fail with its first message. */
async function assertAccount({ session }: HostSession): Promise<void> {
  const { harness, providerAccountId } = session;
  if (!providerAccountId || !isProfileProvider(harness)) return;
  await assertHostProviderAccount(harness, providerAccountId).catch((cause: unknown) => {
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      "The account this conversation uses is not available on this Host. Choose another account in the conversation, then try again.",
      { cause },
    );
  });
}

/** A refusal means that no chat was made. After any other error, a retry may need its workspace. */
const refusedBranch = (error: unknown) =>
  error instanceof HostDomainRefusalError ||
  error instanceof HostDomainAuthorizationError ||
  error instanceof RequestAuthorizationError;

const missingCheckout = (cause?: unknown) =>
  new HostDomainRefusalError(
    "COMMAND_INVALID",
    "validation",
    false,
    "This conversation's checkout is no longer available, so it cannot be branched.",
    { cause },
  );

/**
 * Where the branch works. It shares its source's checkout, except a managed workspace: that has
 * one conversation, so the project's policy chooses another place. A missing checkout is refused,
 * because the kept history describes its files and another folder may hold other ones.
 */
async function prepareDestination(
  ports: BranchPorts,
  source: HostSession,
  command: BranchCommand,
): Promise<Destination> {
  if (source.session.workspaceId) {
    const prepared = await ports.workspaces
      .prepareContextualWorkspace?.({
        source,
        sessionId: branchSessionId(command),
        idempotencyKey: `branch:${command.commandId}:workspace`,
      })
      .catch((error: unknown) => {
        // An earlier attempt prepared it from this chat's old title or branch name. A new request
        // can continue, so it must not look like an unknown result that keeps this id.
        if ((error as { code?: unknown } | null)?.code === "WORKSPACE_IDEMPOTENCY_CONFLICT")
          throw branchChanged("This conversation's title or branch changed. Try again.", error);
        throw error;
      });
    if (!prepared) throw new Error("A separate workspace could not be prepared for this branch.");
    if ("workspaceId" in prepared) {
      if (prepared.workspaceId === source.session.workspaceId)
        throw new Error("A managed workspace cannot be shared with a branch.");
      return { kind: "managed", workspaceId: prepared.workspaceId };
    }
    return {
      kind: "project",
      projectCwd: (await ports.store.project(source.projectId)).cwd,
      cwd: prepared.path,
    };
  }
  const folder = sourceFolder(source);
  const info = await stat(folder).catch((cause: unknown) => {
    throw missingCheckout(cause);
  });
  if (!info.isDirectory()) throw missingCheckout();
  // Refuses a folder inside a managed workspace that has no identity of its own.
  await ports.workspaces.workspaceForSession(source);
  if (isProjectlessScope(source.projectId)) return { kind: "projectless", cwd: folder };
  const projectCwd = (await ports.store.project(source.projectId)).cwd;
  // Git runs here, before the writer is taken.
  const cwd = await resolveHostWorktreeAsync(projectCwd, folder).catch((cause: unknown) => {
    throw missingCheckout(cause);
  });
  return { kind: "shared", projectCwd, cwd };
}

/** Creates a conversation from the Host's full history up to one reply. The source never changes. */
export async function branchSession(raw: unknown, ports: BranchPorts): Promise<CommandReceipt> {
  const command = BranchCommandSchema.parse(raw);
  const { store, engine } = ports;
  const signature = createHash("sha256").update(JSON.stringify(command)).digest("hex");
  const read = async () => {
    await ports.authorize();
    await store.assertAuthority(command.sessionId, command.authorityGeneration);
    return store.session(command.sessionId);
  };
  store.db.assertWriteAdmission();
  const previous = await store.receipt(command.commandId, signature);
  if (previous) return previous;
  const planned = await read();
  try {
    return await writeBranch(planned);
  } catch (error) {
    if (refusedBranch(error))
      // Its Git checks can be slow, so the refusal does not wait. It outlives the request, so it
      // keeps neither the caller's access nor a database scope. It saves one marker in its own
      // transaction, after checking that there is no chat, so a retry or a shutdown is safe at any
      // point. A workspace it misses is removed once it is idle long enough, as after a crash.
      store.db.outsideScope(() => {
        void ports.workspaces
          .releasePrepared(branchSessionId(command))
          .catch((cause: unknown) =>
            console.warn("An unused branch workspace could not be released", cause),
          );
      });
    throw error;
  }

  async function writeBranch(planned: HostSession): Promise<CommandReceipt> {
    branchHistory(planned, command);
    await assertAccount(planned);
    const destination = await prepareDestination(ports, planned, command);
    return store.transaction(async () => {
      const accepted = await store.receipt(command.commandId, signature);
      if (accepted) return accepted;
      // Checked again on the copy this transaction reads.
      const source = await read();
      const kept = branchHistory(source, command);
      if (placeOf(source) !== placeOf(planned))
        throw branchChanged("This conversation moved to another folder. Try again.");
      if (accountOf(source) !== accountOf(planned))
        throw branchChanged("This conversation's account changed. Try again.");
      const shared = destination.kind === "shared" || destination.kind === "projectless";
      const created = await engine.command(
        {
          type: "create",
          commandId: `${command.commandId}:create`,
          projectId: source.projectId,
          ...(destination.kind === "managed"
            ? { workspaceId: destination.workspaceId }
            : destination.kind === "projectless"
              ? {}
              : { workspaceMode: "current", worktreeCwd: destination.cwd }),
          ...branchSettings(source.session),
        },
        undefined,
        {
          early:
            destination.kind === "managed"
              ? { value: { workspaceId: destination.workspaceId } }
              : destination.kind === "projectless"
                ? { value: undefined }
                : {
                    value: undefined,
                    checkout: { projectCwd: destination.projectCwd, cwd: destination.cwd },
                  },
        },
      );
      const target = await store.session(created.sessionId);
      const session = branchedSession(
        target.session,
        source.session,
        kept,
        command.blockId,
        PLACES[destination.kind],
      );
      const saved = await store.save(
        {
          ...target,
          revision: target.revision + 1,
          updatedAt: Date.now(),
          session: {
            ...session,
            ...(destination.kind === "projectless" ? { cwd: destination.cwd } : {}),
            ...(shared && source.session.worktreeCwd
              ? { worktreeCwd: source.session.worktreeCwd }
              : {}),
            ...(shared && source.session.branch ? { branch: source.session.branch } : {}),
          },
        },
        {
          type: "session.branched",
          sourceSessionId: source.session.id,
          sourceBlockId: command.blockId,
          sourceRevision: source.revision,
        },
      );
      const receipt: CommandReceipt = {
        commandId: command.commandId,
        sessionId: saved.session.id,
        revision: saved.revision,
        ...(saved.authorityGeneration === undefined
          ? {}
          : { authorityGeneration: saved.authorityGeneration }),
      };
      await store.recordReceipt(signature, receipt);
      return receipt;
    }, "critical");
  }
}
