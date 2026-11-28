import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationDesktopRelay } from "../conversation/conversation-desktop-relay";
import {
  NativeAdmissionOwner,
  nativeAdmissionBytes,
  nativeAdmissionDigest,
  nativeAdmissionFingerprint,
} from "../assistant/native/assistant-native-admission";
import {
  AssistantVisibilityAdmission,
  type VerifiedProject,
} from "../assistant/native/assistant-visibility-admission";
import { handleVoiceTools } from "../server/tools-voice";
import { AssistantVisibilityFence } from "../assistant/native/assistant-visibility-fence";
import { createAssistantDisclosureRuntime } from "../server/assistant-disclosure";
import { runWithVoiceCallBudget, withVoiceDisclosureStage } from "./voice-call-budget";

const HOST = "host";
const THREAD = "global-room";
const DEVICE = "e".repeat(64);
const closers: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) close();
});

/** The real relay, native admission and fence behind `withRoomProjectScope`; only the desktop is simulated. */
async function integration() {
  const pair = generateKeyPairSync("ed25519");
  const keys = join(await mkdtemp(join(tmpdir(), "voice-call-proof-")), "keys.json");
  await writeFile(
    keys,
    JSON.stringify({
      version: 1,
      generation: "a".repeat(64),
      entries: [
        {
          installationId: "desktop",
          hostId: HOST,
          publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
          fingerprint: nativeAdmissionFingerprint(pair.publicKey),
        },
      ],
    }),
  );
  const native = new NativeAdmissionOwner(keys, HOST, false, () => 5_000_000);
  const fence = new AssistantVisibilityFence();
  const visibility = new AssistantVisibilityAdmission(HOST, native, fence);
  const relay = new ConversationDesktopRelay(HOST);
  closers.push(() => relay.close());
  const signed = async (action: string, value: unknown) => {
    const operationJson = JSON.stringify(value);
    const challenge = await native.challenge({
      installationId: "desktop",
      hostId: HOST,
      action,
      requestDigest: nativeAdmissionDigest(operationJson),
    });
    return {
      operationJson,
      proof: {
        challenge,
        signature: sign(null, nativeAdmissionBytes(challenge), pair.privateKey).toString(
          "base64url",
        ),
      },
    };
  };
  const projects = ["project-a", "project-b"].map((projectId) => ({
    projectId,
    cwd: `/work/${projectId}`,
  }));
  await visibility.reopen(
    await signed("assistant.visibility.reopen", {
      epoch: 0,
      projection: {
        version: 1,
        revision: 1,
        operationId: "operation",
        actor: "issuer",
        snapshot: {
          schemaVersion: 1,
          policyDigest: "a".repeat(64),
          issuer: "issuer",
          privacyRevision: 1,
          visibleProjects: projects.map(({ cwd }) => ({ cwd })),
        },
      },
    }),
    async () => true,
  );
  const dependencies = new Proxy(
    {
      engine: {
        store: {
          environmentId: HOST,
          project: async (id: string) => ({
            cwd: projects.find((project) => project.projectId === id)!.cwd,
          }),
          withProjectIdentityRead: async <T>(
            _proofs: unknown,
            work: (valid: () => boolean) => Promise<T>,
          ) => work(() => true),
          db: {
            withAuthorization: async <T>(_check: unknown, work: () => Promise<T>) => work(),
          },
        },
      },
      assistant: { globalRoomBinding: async () => ({ id: THREAD }) },
      conversationDesktop: relay,
      visibilityAdmission: visibility,
      assistantPorts: {},
    } as Record<string, unknown>,
    {
      get: (target, key) =>
        target[key as string] ?? new Proxy(() => undefined, { get: () => undefined }),
    },
  );
  const { withRoomProjectScope } = createAssistantDisclosureRuntime(dependencies as never);
  // The server binds the runtime's scope onto the shared dependencies; tools-voice reads it there.
  (dependencies as Record<string, unknown>).withRoomProjectScope = withRoomProjectScope;
  let sequence = 0;
  let revision = 1;
  const captures: string[] = [];
  let running = true;
  closers.push(() => {
    running = false;
  });
  void (async () => {
    while (running) {
      for (const request of await relay.take(DEVICE, { waitMs: 20 })) {
        const input = request.input as { action: string; requestId: string; operationHash: string };
        captures.push(String(request.projectId));
        sequence += 1;
        const envelope = await signed("assistant.visibility.capture", {
          environmentId: HOST,
          threadId: String(request.threadId),
          issuer: "issuer",
          relayId: String(request.id),
          projectId: String(request.projectId),
          targetCwd: String(request.targetProjectCwd),
          action: input.action,
          requestId: input.requestId,
          operationHash: input.operationHash,
          projectionRevision: revision,
          policyDigest: "a".repeat(64),
          privacyRevision: 1,
          visibleCwds: [String(request.targetProjectCwd)],
          sequence,
        });
        await relay.finish(String(request.id), envelope, undefined, DEVICE);
      }
    }
  })();
  const reopen = async (nextRevision: number) => {
    revision = nextRevision;
    await visibility.reopen(
      await signed("assistant.visibility.reopen", {
        epoch: fence.currentEpoch(),
        projection: {
          version: 1,
          revision: nextRevision,
          operationId: `operation-${nextRevision}`,
          actor: "issuer",
          snapshot: {
            schemaVersion: 1,
            policyDigest: "a".repeat(64),
            issuer: "issuer",
            privacyRevision: 1,
            visibleProjects: projects.map(({ cwd }) => ({ cwd })),
          },
        },
      }),
      async () => true,
    );
  };
  /** A capture the Host verifies directly, without the relay, at a chosen fence sequence. */
  const verifyDirect = async (projectId: string, at: number) => {
    const cwd = `/work/${projectId}`;
    const operationHash = "b".repeat(64);
    const expected = {
      environmentId: HOST,
      threadId: THREAD,
      projectId,
      targetCwd: cwd,
      action: "ownerQuestions.list",
      requestId: `direct-${at}`,
      operationHash,
      relayId: `relay-${at}`,
    };
    const envelope = await signed("assistant.visibility.capture", {
      ...expected,
      issuer: "issuer",
      projectionRevision: revision,
      policyDigest: "a".repeat(64),
      privacyRevision: 1,
      visibleCwds: [cwd],
      sequence: at,
    });
    let proof: VerifiedProject | undefined;
    await visibility.withCapture(
      envelope,
      expected,
      async () => true,
      async () => undefined,
      (verified) => {
        proof = verified;
      },
    );
    return proof!;
  };
  const call = (projectId: string, requestId = "call-1") => ({
    threadId: THREAD,
    projectId,
    family: "conversation" as const,
    action: "ownerQuestions.list",
    input: {},
    requestId,
  });
  /** The room-operation stage: captures and remembers its proof. */
  const scope = (c: ReturnType<typeof call>) =>
    withRoomProjectScope(
      c,
      async () => true,
      async (valid) => valid(),
    );
  /** The project-result-disclosure stage: may hold the operation stage's proof once. */
  const disclosure = (c: ReturnType<typeof call>) => withVoiceDisclosureStage(() => scope(c));
  return {
    call,
    scope,
    disclosure,
    captures,
    reopen,
    verifyDirect,
    visibility,
    fence,
    skipSequence: (to: number) => {
      sequence = to;
    },
    sequence: () => sequence,
    withRoomProjectScope,
    ports: dependencies.assistantPorts as Record<string, unknown>,
    dependencies,
  };
}

it("proves the project scope once for both stages of one voice tool call", async () => {
  const test = await integration();
  const first = test.call("project-a");
  const stages = await runWithVoiceCallBudget(async () => [
    await test.scope(first),
    await test.disclosure(first),
  ]);
  expect(stages).toEqual([true, true]);
  expect(test.captures).toEqual(["project-a"]);
});

it("lets only the disclosure stage take the proof, and only once", async () => {
  const test = await integration();
  const first = test.call("project-a");
  await runWithVoiceCallBudget(async () => {
    await test.scope(first);
    await test.scope(first);
    await test.disclosure(first);
    await test.disclosure(first);
  });
  expect(test.captures).toEqual(["project-a", "project-a", "project-a"]);
});

it("captures again for a different project in the disclosure stage", async () => {
  const test = await integration();
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a"));
    await test.disclosure(test.call("project-b"));
  });
  expect(test.captures).toEqual(["project-a", "project-b"]);
});

it("captures again for another call id with nothing in between", async () => {
  const test = await integration();
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a", "call-1"));
    await test.disclosure(test.call("project-a", "call-2"));
  });
  expect(test.captures).toEqual(["project-a", "project-a"]);
});

it("captures again when the privacy policy changed between the stages", async () => {
  const test = await integration();
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a"));
    await test.reopen(2);
    await test.disclosure(test.call("project-a"));
  });
  expect(test.captures).toEqual(["project-a", "project-a"]);
});

it("captures again after the fence revoked everything and reopened between the stages", async () => {
  const test = await integration();
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a"));
    await test.fence.revokeAll();
    await test.reopen(1);
    await test.disclosure(test.call("project-a"));
  });
  expect(test.captures).toEqual(["project-a", "project-a"]);
});

it("captures again after the source registration was revoked between the stages", async () => {
  const test = await integration();
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a"));
    const next = test.sequence() + 1;
    await test.fence.revoke({ issuer: "issuer", environmentId: HOST, threadId: THREAD }, next);
    test.skipSequence(next);
    await test.disclosure(test.call("project-a"));
  });
  expect(test.captures).toEqual(["project-a", "project-a"]);
});

it("refuses to hold a verified capture again once a newer one superseded its registration", async () => {
  const test = await integration();
  const old = await test.verifyDirect("project-a", 10);
  expect(test.visibility.canReuse(old)).toBe(true);
  await expect(
    test.visibility.withReusedCapture(
      old,
      async () => true,
      async () => "held",
    ),
  ).resolves.toBe("held");
  await test.verifyDirect("project-a", 11);
  expect(test.visibility.canReuse(old)).toBe(false);
  await expect(
    test.visibility.withReusedCapture(
      old,
      async () => true,
      async () => "held",
    ),
  ).rejects.toThrow("Native project scope revoked.");
});

it("issues exactly one privacy.scope.capture for a project-scoped ownerQuestions.list voice call", async () => {
  const test = await integration();
  const store = (test.dependencies.engine as { store: Record<string, unknown> }).store;
  store.authenticated = async () => true;
  // Stage 1 (room-operation) proves the scope the way the Room dispatcher does for a project read.
  test.ports.roomManagement = async (
    call: ReturnType<typeof test.call>,
    admission: { authorized: () => Promise<boolean> },
  ) => ({
    value: { items: [] },
    source: {
      projectCwd: await test.withRoomProjectScope(
        call,
        admission.authorized,
        async (_valid, source) => source.projectCwd,
      ),
    },
    contributorProjects: [],
  });
  const written: unknown[] = [];
  const request = {
    request: { headers: {} },
    token: "owner-token",
    tokenHash: DEVICE,
    input: { method: "voice.tools.call" },
    params: {
      projectId: "project-a",
      sessionId: undefined as string | undefined,
      threadId: THREAD,
      family: "conversation",
      action: "ownerQuestions.list",
      input: {},
      requestId: "call-real",
    },
    response: { destroyed: false, writableFinished: true, once: () => undefined },
    endResult: async (value: unknown, check: () => Promise<void>) => {
      await check();
      written.push(value);
    },
    result: undefined,
  };
  delete request.params.sessionId;
  await expect(handleVoiceTools(test.dependencies as never, request as never)).resolves.toBe(true);
  expect(written).toEqual([{ items: [] }]);
  expect(test.captures).toEqual(["project-a"]);
});

it("captures again when the proof is older than 5 s, and outside a voice call", async () => {
  const test = await integration();
  const now = vi.spyOn(performance, "now");
  let clock = 1_000;
  now.mockImplementation(() => clock);
  await runWithVoiceCallBudget(async () => {
    await test.scope(test.call("project-a"));
    clock += 5_001;
    await test.scope(test.call("project-a"));
  });
  await test.scope(test.call("project-a", "call-3"));
  await test.scope(test.call("project-a", "call-3"));
  expect(test.captures).toEqual(["project-a", "project-a", "project-a", "project-a"]);
});
