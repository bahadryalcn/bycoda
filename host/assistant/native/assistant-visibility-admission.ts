import { randomUUID } from "node:crypto";
import {
  nativeAdmissionDigest,
  type NativeAdmissionOwner,
  type NativeAdmissionProof,
} from "./assistant-native-admission";
import { AssistantVisibilityFence } from "./assistant-visibility-fence";
import { z } from "zod";

const identity = z.string().min(1).max(200);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const path = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes("\0"));
const counter = z.number().int().nonnegative().safe();
const qualifiedSnapshot = z.strictObject({
  schemaVersion: z.literal(1),
  policyDigest: hash,
  issuer: identity,
  privacyRevision: counter,
  visibleProjects: z.array(z.strictObject({ cwd: path })).max(1000),
});
const captureSchema = z.strictObject({
  environmentId: identity,
  threadId: identity,
  issuer: identity,
  relayId: identity,
  projectId: identity,
  targetCwd: path,
  action: identity,
  requestId: identity,
  operationHash: hash,
  projectionRevision: counter,
  policyDigest: hash,
  privacyRevision: counter,
  visibleCwds: z.array(path).max(1000),
  sequence: counter,
});
const accountCaptureSchema = z.strictObject({
  environmentId: identity,
  threadId: identity,
  issuer: identity,
  relayId: identity,
  requestId: identity,
  operationHash: hash,
  projectionRevision: counter,
  policyDigest: hash,
  privacyRevision: counter,
  sequence: counter,
});
export type ExpectedVisibilityCapture = Pick<
  z.infer<typeof captureSchema>,
  | "environmentId"
  | "threadId"
  | "projectId"
  | "targetCwd"
  | "action"
  | "requestId"
  | "operationHash"
  | "relayId"
>;
export type VisibilityIdentity = {
  installationId: string;
  registryRevision: string;
  visibilityEpoch: number;
  policyGeneration: string;
};
export type ExpectedAccountCapture = Pick<
  z.infer<typeof accountCaptureSchema>,
  "environmentId" | "threadId" | "relayId" | "requestId" | "operationHash"
>;

type VisibilityPolicy = {
  epoch: number;
  revision: number;
  digest: string;
  installationId: string;
  registryRevision: string;
  issuer: string;
  privacyRevision: number;
  generation: string;
};
/** A project capture the Host already verified; it may be held again within its caller's binding. */
export type VerifiedProject = {
  policy: VisibilityPolicy;
  value: z.infer<typeof captureSchema>;
  installationId: string;
  revision: string;
  /** Set when held again without a new desktop capture: its registration is not renewed. */
  reused?: boolean;
};
type VerifiedAccount = {
  policy: VisibilityPolicy;
  value: z.infer<typeof accountCaptureSchema>;
  installationId: string;
  revision: string;
};

/** Native signer supplies exact bytes only after the durable projection commit and issuer checks. */
export class AssistantVisibilityAdmission {
  private policy?: VisibilityPolicy;
  constructor(
    private readonly hostId: string,
    private readonly native: NativeAdmissionOwner,
    private readonly fence: AssistantVisibilityFence,
  ) {}

  async reopen(
    input: Record<string, unknown>,
    authorized: () => Promise<boolean>,
  ): Promise<{ epoch: number }> {
    if (
      Object.keys(input).sort().join(",") !== "operationJson,proof" ||
      typeof input.operationJson !== "string" ||
      Buffer.byteLength(input.operationJson, "utf8") > 1024 * 1024 ||
      !input.proof ||
      typeof input.proof !== "object"
    )
      throw new Error("Invalid Room visibility proof.");
    const operation: unknown = JSON.parse(input.operationJson);
    if (!operation || typeof operation !== "object" || Array.isArray(operation))
      throw new Error("Invalid Room visibility operation.");
    const value = operation as Record<string, unknown>;
    const projection = value.projection as Record<string, unknown> | null;
    if (
      Object.keys(value).sort().join(",") !== "epoch,projection" ||
      !Number.isSafeInteger(value.epoch) ||
      (value.epoch as number) < 0 ||
      !projection ||
      typeof projection !== "object" ||
      Array.isArray(projection) ||
      Object.keys(projection).sort().join(",") !== "actor,operationId,revision,snapshot,version" ||
      projection.version !== 1 ||
      !Number.isSafeInteger(projection.revision) ||
      (projection.revision as number) < 1 ||
      typeof projection.operationId !== "string" ||
      !projection.operationId ||
      projection.operationId.length > 200 ||
      typeof projection.actor !== "string" ||
      !projection.actor ||
      projection.actor.length > 200 ||
      !projection.snapshot ||
      typeof projection.snapshot !== "object" ||
      Array.isArray(projection.snapshot)
    )
      throw new Error("Invalid committed Room visibility projection.");
    const proof = input.proof as NativeAdmissionProof;
    const snapshot = qualifiedSnapshot.parse(projection.snapshot);
    if (snapshot.issuer !== projection.actor) throw new Error("Privacy projection issuer changed.");
    const installationId = proof?.challenge?.installationId;
    if (typeof installationId !== "string" || !(await authorized()))
      throw new Error("Room visibility authority unavailable.");
    const request = {
      installationId,
      hostId: this.hostId,
      action: "assistant.visibility.reopen",
      requestDigest: nativeAdmissionDigest(input.operationJson),
    };
    const revision = await this.native.consume(request, proof);
    if (!(await authorized()) || !(await this.native.current(installationId, revision)))
      throw new Error("Room visibility authority revoked.");
    const epoch = value.epoch as number;
    this.fence.reopen(epoch);
    this.policy = {
      epoch,
      revision: projection.revision as number,
      digest: snapshot.policyDigest,
      installationId,
      registryRevision: revision,
      issuer: snapshot.issuer,
      privacyRevision: snapshot.privacyRevision,
      generation: randomUUID(),
    };
    return { epoch };
  }

  /** Whether this installation's committed privacy policy is the one in force right now. */
  async qualified(installationId: string): Promise<boolean> {
    const policy = this.policy;
    return (
      !!policy &&
      policy.installationId === installationId &&
      this.currentPolicyOf(policy) &&
      (await this.native.current(installationId, policy.registryRevision))
    );
  }

  /** Body must retain the canonical effect promise, never an observer timeout. */
  currentIdentity(identity: VisibilityIdentity): boolean {
    const policy = this.policy;
    return (
      !!policy &&
      policy.epoch === this.fence.currentEpoch() &&
      policy.epoch === identity.visibilityEpoch &&
      policy.generation === identity.policyGeneration &&
      policy.installationId === identity.installationId &&
      policy.registryRevision === identity.registryRevision
    );
  }
  async withAccountCapture<T>(
    envelope: unknown,
    expected: {
      environmentId: string;
      threadId: string;
      relayId: string;
      requestId: string;
      operationHash: string;
    },
    authorized: () => Promise<boolean>,
    body: (valid: () => boolean, identity: VisibilityIdentity & { issuer: string }) => Promise<T>,
  ): Promise<T> {
    const policy = this.policy;
    const currentPolicy = () =>
      !!policy && this.policy === policy && this.fence.currentEpoch() === policy.epoch;
    const input = z
      .strictObject({
        operationJson: z.string().max(128000),
        proof: z.unknown(),
      })
      .parse(envelope);
    const capture = accountCaptureSchema.parse(JSON.parse(input.operationJson));
    for (const key of [
      "environmentId",
      "threadId",
      "relayId",
      "requestId",
      "operationHash",
    ] as const)
      if (capture[key] !== expected[key]) throw new Error("Native account source changed.");
    if (
      capture.environmentId !== this.hostId ||
      !capture.sequence ||
      !currentPolicy() ||
      capture.projectionRevision !== policy!.revision ||
      capture.policyDigest !== policy!.digest ||
      capture.privacyRevision !== policy!.privacyRevision ||
      !(await authorized())
    )
      throw new Error("Native account qualification unavailable.");
    const proof = input.proof as NativeAdmissionProof;
    const installationId = identity.parse(proof?.challenge?.installationId);
    const revision = await this.native.consume(
      {
        installationId,
        hostId: this.hostId,
        action: "assistant.account.capture",
        requestDigest: nativeAdmissionDigest(input.operationJson),
      },
      proof,
    );
    if (
      installationId !== policy!.installationId ||
      revision !== policy!.registryRevision ||
      capture.issuer !== policy!.issuer
    )
      throw new Error("Native account issuer or trust changed.");
    return this.native.withEffect(installationId, revision, async (registry) => {
      if (!currentPolicy() || !(await authorized()))
        throw new Error("Native account scope revoked.");
      const source = {
        issuer: capture.issuer,
        environmentId: this.hostId,
        threadId: capture.threadId,
      };
      this.fence.register(source, capture.sequence, [], policy!.epoch);
      const permit = this.fence.acquireSource(source);
      try {
        const valid = () => registry.valid() && currentPolicy() && permit.valid();
        if (!valid()) throw new Error("Native account scope revoked.");
        const result = await body(valid, {
          installationId,
          registryRevision: revision,
          visibilityEpoch: policy!.epoch,
          policyGeneration: policy!.generation,
          issuer: capture.issuer,
        });
        if (!valid() || !(await authorized())) throw new Error("Native account scope revoked.");
        return result;
      } finally {
        permit.release();
      }
    });
  }
  async withCapture<T>(
    envelope: unknown,
    expected: ExpectedVisibilityCapture,
    authorized: () => Promise<boolean>,
    body: (valid: () => boolean, identity: VisibilityIdentity) => Promise<T>,
    onVerified?: (proof: VerifiedProject) => void,
  ): Promise<T> {
    const collected = this.collect(authorized);
    const verified = await collected.project(envelope, expected);
    onVerified?.(verified);
    return collected.run(body);
  }

  /**
   * Whether an earlier verified capture can be held again: same trusted policy, and the fence
   * still carries the registration that capture made. Anything else needs a new capture.
   */
  canReuse(proof: VerifiedProject): boolean {
    return (
      this.currentPolicyOf(proof.policy) &&
      this.fence.registered(
        {
          issuer: proof.value.issuer,
          environmentId: this.hostId,
          threadId: proof.value.threadId,
        },
        proof.value.sequence,
      )
    );
  }

  /** Holds an already verified capture again; its native proof was consumed when first verified. */
  withReusedCapture<T>(
    proof: VerifiedProject,
    authorized: () => Promise<boolean>,
    body: (valid: () => boolean, identity: VisibilityIdentity) => Promise<T>,
  ): Promise<T> {
    return this.withVerified([{ ...proof, reused: true }], [], authorized, body);
  }

  /**
   * Native proofs live seconds, and every source costs a desktop round trip. A caller that
   * captures many sources therefore verifies each proof the moment it arrives, then runs the
   * body once under the one shared native registry lease over all of them.
   */
  collect(authorized: () => Promise<boolean>) {
    const projects: VerifiedProject[] = [];
    const accounts: VerifiedAccount[] = [];
    return {
      project: async (envelope: unknown, expected: ExpectedVisibilityCapture) => {
        const verified = await this.verifyProject(envelope, expected, authorized);
        projects.push(verified);
        return verified;
      },
      account: async (envelope: unknown, expected: ExpectedAccountCapture) => {
        accounts.push(await this.verifyAccount(envelope, expected, authorized));
      },
      run: <T>(
        body: (
          valid: () => boolean,
          identity: VisibilityIdentity & { issuer: string },
        ) => Promise<T>,
      ) => this.withVerified(projects, accounts, authorized, body),
    };
  }

  /** Verifies and holds sources that already arrived together. */
  async withCaptures<T>(
    inputs: Array<{ envelope: unknown; expected: ExpectedVisibilityCapture }>,
    authorized: () => Promise<boolean>,
    body: (valid: () => boolean, identity: VisibilityIdentity & { issuer: string }) => Promise<T>,
    accountInputs: Array<{
      envelope: unknown;
      expected: ExpectedAccountCapture;
    }> = [],
  ): Promise<T> {
    if ((!inputs.length && !accountInputs.length) || inputs.length + accountInputs.length > 1000)
      throw new Error("Invalid native source scope count.");
    const collected = this.collect(authorized);
    for (const { envelope, expected } of inputs) await collected.project(envelope, expected);
    for (const { envelope, expected } of accountInputs) await collected.account(envelope, expected);
    return collected.run(body);
  }

  private async verifyProject(
    envelope: unknown,
    expected: ExpectedVisibilityCapture,
    authorized: () => Promise<boolean>,
  ): Promise<VerifiedProject> {
    const policy = this.policy;
    const input = z
      .strictObject({
        operationJson: z.string().max(128000),
        proof: z.unknown(),
      })
      .parse(envelope);
    const capture = captureSchema.parse(JSON.parse(input.operationJson));
    for (const key of [
      "environmentId",
      "threadId",
      "projectId",
      "targetCwd",
      "action",
      "requestId",
      "operationHash",
      "relayId",
    ] as const)
      if (capture[key] !== expected[key]) throw new Error("Native project scope changed.");
    if (
      capture.environmentId !== this.hostId ||
      !capture.sequence ||
      !capture.visibleCwds.includes(expected.targetCwd)
    )
      throw new Error("Project scope unavailable.");
    if (
      !policy ||
      !this.currentPolicyOf(policy) ||
      capture.projectionRevision !== policy.revision ||
      capture.policyDigest !== policy.digest ||
      capture.privacyRevision !== policy.privacyRevision ||
      !(await authorized())
    )
      throw new Error("Native project qualification unavailable.");
    const proof = input.proof as NativeAdmissionProof;
    const installationId = identity.parse(proof?.challenge?.installationId);
    const revision = await this.native.consume(
      {
        installationId,
        hostId: this.hostId,
        action: "assistant.visibility.capture",
        requestDigest: nativeAdmissionDigest(input.operationJson),
      },
      proof,
    );
    if (
      installationId !== policy.installationId ||
      revision !== policy.registryRevision ||
      capture.issuer !== policy.issuer
    )
      throw new Error("Native project issuer or trust changed.");
    return { policy, value: capture, installationId, revision };
  }

  private async verifyAccount(
    envelope: unknown,
    expected: ExpectedAccountCapture,
    authorized: () => Promise<boolean>,
  ): Promise<VerifiedAccount> {
    const policy = this.policy;
    const input = z
      .strictObject({
        operationJson: z.string().max(128000),
        proof: z.unknown(),
      })
      .parse(envelope);
    const capture = accountCaptureSchema.parse(JSON.parse(input.operationJson));
    for (const key of [
      "environmentId",
      "threadId",
      "relayId",
      "requestId",
      "operationHash",
    ] as const)
      if (capture[key] !== expected[key]) throw new Error("Native account source changed.");
    if (
      capture.environmentId !== this.hostId ||
      !capture.sequence ||
      !policy ||
      !this.currentPolicyOf(policy) ||
      capture.projectionRevision !== policy.revision ||
      capture.policyDigest !== policy.digest ||
      capture.privacyRevision !== policy.privacyRevision ||
      !(await authorized())
    )
      throw new Error("Native account qualification unavailable.");
    const proof = input.proof as NativeAdmissionProof;
    const installationId = identity.parse(proof?.challenge?.installationId);
    const revision = await this.native.consume(
      {
        installationId,
        hostId: this.hostId,
        action: "assistant.account.capture",
        requestDigest: nativeAdmissionDigest(input.operationJson),
      },
      proof,
    );
    if (
      installationId !== policy.installationId ||
      revision !== policy.registryRevision ||
      capture.issuer !== policy.issuer
    )
      throw new Error("Native account issuer or trust changed.");
    return { policy, value: capture, installationId, revision };
  }

  private currentPolicyOf(policy: VisibilityPolicy): boolean {
    return this.policy === policy && this.fence.currentEpoch() === policy.epoch;
  }

  private async withVerified<T>(
    captures: VerifiedProject[],
    accounts: VerifiedAccount[],
    authorized: () => Promise<boolean>,
    body: (valid: () => boolean, identity: VisibilityIdentity & { issuer: string }) => Promise<T>,
  ): Promise<T> {
    if ((!captures.length && !accounts.length) || captures.length + accounts.length > 1000)
      throw new Error("Invalid native source scope count.");
    const first = captures[0] ?? accounts[0];
    const policy = first.policy;
    const currentPolicy = () => this.currentPolicyOf(policy);
    if (
      [...captures, ...accounts].some(
        (item) =>
          item.policy !== policy ||
          item.installationId !== first.installationId ||
          item.revision !== first.revision ||
          item.value.issuer !== first.value.issuer,
      )
    )
      throw new Error("Native project scopes do not share one trusted native issuer.");
    if (!currentPolicy() || !(await authorized())) throw new Error("Native project scope revoked.");
    return this.native.withEffect(first.installationId, first.revision, async (registry) => {
      if (!currentPolicy() || !(await authorized()))
        throw new Error("Native project scope revoked.");
      const permits: Array<{ valid(): boolean; release(): void }> = [];
      try {
        const threads = new Map<
          string,
          { projects: VerifiedProject[]; accounts: VerifiedAccount[] }
        >();
        for (const capture of captures) {
          const group = threads.get(capture.value.threadId) ?? {
            projects: [],
            accounts: [],
          };
          group.projects.push(capture);
          threads.set(capture.value.threadId, group);
        }
        for (const account of accounts) {
          const group = threads.get(account.value.threadId) ?? {
            projects: [],
            accounts: [],
          };
          group.accounts.push(account);
          threads.set(account.value.threadId, group);
        }
        for (const [threadId, group] of threads) {
          const source = {
            issuer: first.value.issuer,
            environmentId: this.hostId,
            threadId,
          };
          const targets = group.projects.map(({ value }) => ({
            projectId: value.projectId,
            cwd: value.targetCwd,
          }));
          const sequence = Math.max(
            ...[...group.projects, ...group.accounts].map((item) => item.value.sequence),
          );
          if (group.projects.some((item) => item.reused)) {
            // A held-again capture keeps its first registration; a newer one supersedes it.
            if (
              group.projects.some((item) => !item.reused) ||
              !this.fence.registered(source, sequence)
            )
              throw new Error("Native project scope revoked.");
          } else this.fence.register(source, sequence, targets, policy.epoch);
          for (const target of targets) permits.push(this.fence.acquire(source, target));
          if (group.accounts.length) permits.push(this.fence.acquireSource(source));
        }
        const valid = () =>
          registry.valid() && currentPolicy() && permits.every((permit) => permit.valid());
        if (!valid()) throw new Error("Native project scope revoked.");
        const result = await body(valid, {
          installationId: first.installationId,
          registryRevision: first.revision,
          visibilityEpoch: policy.epoch,
          policyGeneration: policy.generation,
          issuer: first.value.issuer,
        });
        if (!valid() || !(await authorized()))
          throw new Error("Native project scope revoked; inspect its original receipt.");
        return result;
      } finally {
        for (const permit of permits) permit.release();
      }
    });
  }
}
