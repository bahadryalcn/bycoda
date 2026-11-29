import { type LocalSessionLocator } from "../../src/features/sessions/model/localSessionReference";
import { type HostSession } from "../../src/features/connections/model/protocol";
import { type Session } from "../../src/features/sessions/model/session";
import { skillInvocationTokens } from "../../src/features/skills/model/skillTokens";
import { AttachmentOwnership } from "../attachments/attachment-ownership";
import { RemoteActivityFeed } from "../desktop/remoteActivity";
import { SessionQueues } from "../sessions/session-queue";
import type { ServerBindings } from "./bindings";

/** A stored session without `session.blocks`; `lastUserText` is the last user block's text ("" if none). */
export type SessionMeta = Omit<HostSession, "session"> & {
  session: Omit<Session, "blocks">;
  lastUserText: string;
};

export async function createSessionsRuntime(
  dependencies: Pick<ServerBindings, "engine">,
  publish: (runtime: Awaited<ReturnType<typeof createSessionsRuntime>>) => void,
) {
  publish({
    get sessionRead() {
      return sessionRead;
    },
    get inHost() {
      return inHost;
    },
    get localSessionReference() {
      return localSessionReference;
    },
    get remoteActivity() {
      return remoteActivity;
    },
    get sessionQueues() {
      return sessionQueues;
    },
    get attachmentOwnership() {
      return attachmentOwnership;
    },
    get featureSession() {
      return featureSession;
    },
    get featureMeta() {
      return featureMeta;
    },
    get queueSessionKnown() {
      return queueSessionKnown;
    },
    get explicitSkillNames() {
      return explicitSkillNames;
    },
  });

  const sessionRead = <T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> =>
    signal ? dependencies.engine.store.withReadCancellation(signal, work) : work();
  const inHost = async (id: string, signal?: AbortSignal) => {
    return !!(await sessionRead(signal, () => dependencies.engine.store.sessionAuthority(id)));
  };
  const localSessionReference = async (id: string): Promise<LocalSessionLocator | undefined> =>
    (await inHost(id))
      ? {
          kind: "host",
          environmentId: dependencies.engine.store.environmentId,
          sessionId: id,
        }
      : undefined;
  const remoteActivity = new RemoteActivityFeed();
  const sessionQueues = new SessionQueues(dependencies.engine.store.db);
  await sessionQueues.ready;
  const attachmentOwnership = new AttachmentOwnership(dependencies.engine.store);
  void attachmentOwnership.ready.catch(() => {});
  const featureSession = async (id: string) => await dependencies.engine.store.session(id);
  /** A stored session with its last user block's text, for call sites that decide on settings. */
  const featureMeta = async (id: string): Promise<SessionMeta> => {
    const hosted = await dependencies.engine.store.session(id);
    const lastUser = hosted.session.blocks.findLast((block) => block.role === "user");
    return { ...hosted, lastUserText: lastUser?.text ?? "" };
  };
  /** Existence check for queue calls: the session's status, or the "not found" refusal. */
  const queueSessionKnown = async (id: string) => await dependencies.engine.store.sessionStatus(id);
  const explicitSkillNames = async (id: string) =>
    skillInvocationTokens((await featureMeta(id)).lastUserText).map((token) =>
      token.name.replace(/^skill:/, ""),
    );
  return {
    sessionRead,
    inHost,
    localSessionReference,
    remoteActivity,
    sessionQueues,
    attachmentOwnership,
    featureSession,
    featureMeta,
    queueSessionKnown,
    explicitSkillNames,
  };
}
