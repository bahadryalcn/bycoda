import { killChild } from "../../core/child";
import {
  createProviderRetirementLedger,
  withProviderRetirement,
} from "../../core/providerRetirement";
import {
  acquireHarnessBridge,
  createChildProcessHandle,
  spawnChild,
  watchChild,
  writeChild,
} from "../../core/child";
import { providersRunOnHost, runProviderOperation } from "../../core/hostOperation";
import { PiRpc } from "./piClient";
import { PI_FLAVOR, OMP_FLAVOR, type PiFlavor } from "./piFlavor";
import { nativeCommandInvocation, type NativeCommand } from "../../core/nativeCommands";
import { skillDisabled, type SkillPolicy } from "../../core/skillPolicy";
import {
  asRecord,
  buildPiSpawnArgs,
  extensionUiResponse,
  needsExtensionUiReply,
  parseExtensionUiRequest,
} from "./piProtocol";

const retirements = createProviderRetirementLedger("pi.skills", killChild);

const REQUEST_TIMEOUT_MS = 45_000;

export type PiSkillCommand = {
  name: string;
  description: string;
  invocation: string;
  source: "pi";
};

export async function discoverPiSkills(cwd: string): Promise<PiSkillCommand[]> {
  if (providersRunOnHost())
    return runProviderOperation<PiSkillCommand[]>({
      name: "commands.discover",
      harness: "pi",
      cwd,
    });
  return piSkillsFromRpcData(await discoverCommands(PI_FLAVOR, cwd, "get_commands"));
}

export async function discoverOmpCommands(
  cwd: string,
  sessionId?: string,
): Promise<NativeCommand[]> {
  if (providersRunOnHost())
    return runProviderOperation<NativeCommand[]>({
      name: "commands.discover",
      harness: "omp",
      cwd,
      ...(sessionId ? { sessionId } : {}),
    });
  return ompCommandsFromRpcData(await discoverCommands(OMP_FLAVOR, cwd, "get_available_commands"));
}

function probeWait<T>(signal: AbortSignal | undefined, pending: Promise<T>): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const cancelled = () => reject(signal.reason);
    if (signal.aborted) cancelled();
    else signal.addEventListener("abort", cancelled, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", cancelled);
        if (signal.aborted) cancelled();
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", cancelled);
        reject(signal.aborted ? signal.reason : error);
      },
    );
  });
}

async function discoverCommands(
  flavor: PiFlavor,
  cwd: string,
  command: string,
  signal?: AbortSignal,
  retirementOwnerKey?: string,
): Promise<unknown> {
  signal?.throwIfAborted();
  const { path } = await probeWait(signal, flavor.resolveBinary());
  signal?.throwIfAborted();
  const childId = `bycoda-${flavor.id}-skills-${crypto.randomUUID()}`;
  const skillProcess = retirements.admit(
    createChildProcessHandle(childId, undefined, "management"),
    retirementOwnerKey ?? `${flavor.id}.skills`,
  );
  let releaseBridge: (() => void) | undefined;
  const acquired = acquireHarnessBridge().then((release) => {
    if (signal?.aborted) release();
    else releaseBridge = release;
  });
  const replyToUi = (record: Record<string, unknown>) => {
    const request = parseExtensionUiRequest(record);
    if (!request || !needsExtensionUiReply(request)) return;
    void writeChild(skillProcess, JSON.stringify(extensionUiResponse(request, "deny"))).catch(
      () => undefined,
    );
  };
  let rpc: PiRpc | undefined;

  return withProviderRetirement(
    async () => {
      await probeWait(signal, acquired);
      signal?.throwIfAborted();
      rpc = new PiRpc(skillProcess, replyToUi, flavor.label);
      const client = rpc;
      watchChild(
        skillProcess,
        (line) => client.pushLine(line),
        () => client.close(new Error(`${flavor.label} skill probe exited`)),
      );
      await probeWait(
        signal,
        spawnChild(
          skillProcess,
          path,
          buildPiSpawnArgs(flavor, { noSession: true }),
          cwd,
          undefined,
          flavor.id,
        ),
      );
      signal?.throwIfAborted();
      const response = await probeWait(signal, rpc.request({ type: command }, REQUEST_TIMEOUT_MS));
      return asRecord(response)?.data;
    },
    async () => {
      rpc?.close();
      await retirements.retire([skillProcess]);
      releaseBridge?.();
    },
  );
}

/** Preserve stock Pi's configured/package skills; never reconstruct its catalog from our disk scan. */
export async function allowedPiSkillPaths(
  flavor: PiFlavor,
  cwd: string,
  policy: SkillPolicy,
  signal?: AbortSignal,
  retirementOwnerKey?: string,
): Promise<string[]> {
  if (flavor.id !== "pi") throw new Error("Skill path probing requires stock Pi.");
  const data = await discoverCommands(flavor, cwd, "get_commands", signal, retirementOwnerKey);
  return allowedPiSkillPathsFromData(data, policy);
}

export function allowedPiSkillPathsFromData(data: unknown, policy: SkillPolicy): string[] {
  const commands = asRecord(data)?.commands;
  if (!Array.isArray(commands))
    throw new Error(
      "Provider did not report its skill catalog; cannot apply bycoda skill restrictions.",
    );
  const paths: string[] = [];
  for (const value of commands) {
    const command = asRecord(value);
    if (command?.source !== "skill") continue;
    const name = typeof command.name === "string" ? command.name.replace(/^skill:/, "") : "";
    const path = asRecord(command.sourceInfo)?.path ?? command.path;
    if (skillDisabled(policy, { name, path: typeof path === "string" ? path : undefined }))
      continue;
    if (!name || typeof path !== "string" || !path || path.startsWith("-"))
      throw new Error(
        "This provider version does not report skill paths. Update it before using bycoda skill restrictions.",
      );
    paths.push(path);
  }
  return [...new Set(paths)];
}

/** Whether omp could list a skill that is off; only then is its launch filtered. */
export const ompSkillsRestricted = (
  policy: SkillPolicy | undefined,
  installed: readonly { name: string; path: string }[] | undefined,
): boolean => !!policy && !!installed?.some((skill) => skillDisabled(policy, skill));

/**
 * The names omp may list. It takes one `--skills` filter, so its own catalog is asked first: a
 * filter made from our disk scan would drop the skills that only omp knows.
 */
export async function allowedOmpSkillNames(
  cwd: string,
  policy: SkillPolicy,
  installed: readonly { name: string; path: string }[],
  signal?: AbortSignal,
  retirementOwnerKey?: string,
): Promise<string[]> {
  const data = await discoverCommands(
    OMP_FLAVOR,
    cwd,
    "get_available_commands",
    signal,
    retirementOwnerKey,
  );
  // omp reports no paths, so a copy that is off by its path takes the whole name away.
  const off = new Set(
    installed.filter((skill) => skillDisabled(policy, skill)).map((skill) => skill.name),
  );
  return ompCommandsFromRpcData(data)
    .filter((command) => command.origin === "skill")
    .map((command) => command.name.replace(/^skill:/, ""))
    .filter(
      (name) => !off.has(name) && !skillDisabled(policy, { name }) && !/[,*?[\]{}!]/.test(name),
    );
}

export function ompCommandsFromRpcData(data: unknown): NativeCommand[] {
  const commands = asRecord(data)?.commands;
  if (!Array.isArray(commands))
    throw new Error("OMP get_available_commands returned no commands array");
  const seen = new Set<string>();
  return commands.flatMap((value): NativeCommand[] => {
    const row = asRecord(value);
    const name = row?.name;
    if (typeof name !== "string" || !name || /[\s/\\]/.test(name) || seen.has(name)) return [];
    seen.add(name);
    const aliases = Array.isArray(row?.aliases)
      ? row.aliases.filter(
          (alias): alias is string =>
            typeof alias === "string" && !!alias && !/[\s/\\]/.test(alias),
        )
      : [];
    const hint = asRecord(row?.input)?.hint;
    const subcommands = Array.isArray(row?.subcommands)
      ? row.subcommands.flatMap((value) => {
          const sub = asRecord(value);
          if (typeof sub?.name !== "string" || !sub.name) return [];
          return [
            {
              name: sub.name,
              ...(typeof sub.description === "string" ? { description: sub.description } : {}),
              ...(typeof sub.usage === "string" ? { usage: sub.usage } : {}),
            },
          ];
        })
      : [];
    return [
      {
        name,
        invocation: nativeCommandInvocation("omp", name),
        source: "omp",
        description: typeof row?.description === "string" ? row.description : "",
        ...(typeof row?.source === "string" ? { origin: row.source } : {}),
        ...(aliases.length ? { aliases } : {}),
        ...(typeof hint === "string" ? { inputHint: hint } : {}),
        ...(subcommands.length ? { subcommands } : {}),
      },
    ];
  });
}

export function piSkillsFromRpcData(data: unknown): PiSkillCommand[] {
  const commands = asRecord(data)?.commands;
  if (!Array.isArray(commands)) {
    throw new Error("Pi get_commands returned no commands array");
  }

  const seen = new Set<string>();
  const skills: PiSkillCommand[] = [];
  for (const value of commands) {
    const command = asRecord(value);
    const invocation = command?.name;
    if (
      command?.source !== "skill" ||
      typeof invocation !== "string" ||
      !invocation.startsWith("skill:") ||
      seen.has(invocation)
    ) {
      continue;
    }
    const name = invocation.slice("skill:".length);
    if (!name) continue;
    seen.add(invocation);
    skills.push({
      name,
      description: typeof command.description === "string" ? command.description : "",
      invocation,
      source: "pi",
    });
  }
  return skills;
}
