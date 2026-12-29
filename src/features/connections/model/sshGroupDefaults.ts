import { t } from "../../../shared/i18n";
import { invoke } from "@tauri-apps/api/core";
import { validSshJumpFileReference } from "./sshJumpPolicies";
import { validSshEndpointPreview } from "./sshEndpointReview";
import { refreshServerInventory, type SshEndpoint } from "./serverInventory";
/** The inherited field's label; a provenance key this build does not know is shown as sent. */
export function sshInheritedFieldLabel(field: string): string {
  switch (field) {
    case "user":
      return t("SSH user");
    case "port":
      return t("SSH port");
    case "identityFile":
      return t("Identity file");
    case "certificateFile":
      return t("Public SSH certificate file");
    default:
      return field;
  }
}
export const SSH_INHERITED_FIELDS = ["user", "port", "identityFile", "certificateFile"] as const;
export type SshInheritedField = (typeof SSH_INHERITED_FIELDS)[number];
export type SshInheritance = { groupId: string; fields: SshInheritedField[]; environment: boolean };
export type SshGroupDefaults = {
  id: string;
  revision: number;
  name: string;
  defaults: { user?: string; port?: number; identityFile?: string; certificateFile?: string };
  environment: { name: string; value: string }[];
  shellKind?: "posix" | "powershell";
};
export type SshConfigurationPreview = {
  connectionId: string;
  inheritance: SshInheritance | null;
  configuration: {
    endpoint: SshEndpoint;
    provenance: Record<
      string,
      { source: "connection" | "default" | "group"; groupId?: string; revision?: number }
    >;
    environment: { name: string; value: string }[];
    shellKind?: "posix" | "powershell" | null;
    digest: string;
  };
};
export type SshGroupDraft = {
  id: string;
  revision: number;
  name: string;
  user: string;
  port: string;
  identityFile: string;
  certificateFile: string;
  environment: { name: string; value: string }[];
  shellKind: "posix" | "powershell";
};
export function sshGroupDraft(profile?: SshGroupDefaults): SshGroupDraft {
  return {
    id: profile?.id ?? crypto.randomUUID(),
    revision: profile?.revision ?? 0,
    name: profile?.name ?? "",
    user: profile?.defaults.user ?? "",
    port: profile?.defaults.port == null ? "" : String(profile.defaults.port),
    identityFile: profile?.defaults.identityFile ?? "",
    certificateFile: profile?.defaults.certificateFile ?? "",
    environment: profile?.environment.map((entry) => ({ ...entry })) ?? [],
    shellKind: profile?.shellKind ?? "posix",
  };
}
const POWERSHELL_COMMAND_BUDGET = 8000;
const POWERSHELL_PROLOGUE_PREFIX =
  "$__bycodaEnv=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('";
const POWERSHELL_PROLOGUE_SUFFIX =
  "'))|Microsoft.PowerShell.Utility\\ConvertFrom-Json;foreach($__bycodaEntry in $__bycodaEnv.PSObject.Properties){[Environment]::SetEnvironmentVariable([string]$__bycodaEntry.Name,[string]$__bycodaEntry.Value,'Process')};\n";
const POWERSHELL_WRAPPER_PREFIX =
  "pwsh -NoLogo -NoExit -Command \"[ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('";
const POWERSHELL_WRAPPER_SUFFIX = "'))).Invoke()\"";

function base64EncodedLength(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4;
}

/** Exact byte length of the standalone PowerShell command rendered natively by `ssh_environment.rs`. */
export function powershellEnvironmentCommandBytes(
  environment: readonly { name: string; value: string }[],
): number {
  if (!environment.length) return 0;
  const sorted = [...environment].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  const record: Record<string, string> = Object.create(null);
  for (const entry of sorted) record[entry.name] = entry.value;
  const jsonBytes = new TextEncoder().encode(JSON.stringify(record)).length;
  const prologueBytes =
    POWERSHELL_PROLOGUE_PREFIX.length +
    base64EncodedLength(jsonBytes) +
    POWERSHELL_PROLOGUE_SUFFIX.length;
  return (
    POWERSHELL_WRAPPER_PREFIX.length +
    base64EncodedLength(prologueBytes) +
    POWERSHELL_WRAPPER_SUFFIX.length
  );
}

export type SshGroupDraftError = "powershell-budget" | "invalid";

function validateDraft(
  draft: SshGroupDraft,
):
  | { profile: SshGroupDefaults; error?: undefined }
  | { profile?: undefined; error: SshGroupDraftError } {
  if (
    !draft.name.trim() ||
    new TextEncoder().encode(draft.name).length > 200 ||
    draft.environment.length > 32
  )
    return { error: "invalid" };
  // oxlint-disable-next-line no-control-regex -- mirrors native public profile-name bounds
  if (/[\x00-\x1f\x7f-\x9f]/.test(draft.name)) return { error: "invalid" };
  if (
    !validSshEndpointPreview({
      host: "validation.invalid",
      port: draft.port ? Number(draft.port) : 22,
      user: draft.user || undefined,
      identityFile: draft.identityFile || undefined,
      certificateFile: draft.certificateFile || undefined,
    })
  )
    return { error: "invalid" };
  if (
    [draft.identityFile, draft.certificateFile].some(
      (value) => value.includes("-----BEGIN") || value.includes("-----END"),
    )
  )
    return { error: "invalid" };
  if (
    draft.user &&
    (!/^[a-zA-Z0-9._-]+$/.test(draft.user) || draft.user.startsWith("-") || draft.user.length > 128)
  )
    return { error: "invalid" };
  if (
    draft.port &&
    (!/^\d+$/.test(draft.port) || Number(draft.port) < 1 || Number(draft.port) > 65535)
  )
    return { error: "invalid" };
  if (
    !validSshJumpFileReference(draft.identityFile) ||
    !validSshJumpFileReference(draft.certificateFile)
  )
    return { error: "invalid" };
  const names = new Set<string>();
  let total = 0;
  const reserved = new Set(
    "PATH HOME USER LOGNAME SHELL ENV BASH_ENV SHELLOPTS BASHOPTS ZDOTDIR FPATH CDPATH IFS PS1 PS2 PS4 PROMPT_COMMAND PROMPT COMSPEC PATHEXT SYSTEMROOT WINDIR PSMODULEPATH NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED PYTHONPATH PYTHONHOME PYTHONSTARTUP RUBYOPT RUBYLIB PERL5OPT PERL5LIB JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS CLASSPATH DOTNET_STARTUP_HOOKS DOTNET_ADDITIONAL_DEPS DOTNET_SHARED_STORE SSL_CERT_FILE SSL_CERT_DIR GIT_SSL_NO_VERIFY GIT_EXEC_PATH GIT_TEMPLATE_DIR".split(
      " ",
    ),
  );
  const sensitive = [
    "TOKEN",
    "PASSWORD",
    "PASSPHRASE",
    "SECRET",
    "CREDENTIAL",
    "PRIVATE_KEY",
    "API_KEY",
    "ACCESS_KEY",
    "AUTHORIZATION",
  ];
  const prefixes = ["LD_", "DYLD_", "SSH_", "BYCODA_", "BASH_FUNC_", "GIT_CONFIG_", "GIT_SSH"];
  for (const entry of draft.environment) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.name) ||
      entry.name.length > 128 ||
      new TextEncoder().encode(entry.value).length > 4096 ||
      names.has(draft.shellKind === "powershell" ? entry.name.toUpperCase() : entry.name)
    )
      return { error: "invalid" };
    // oxlint-disable-next-line no-control-regex -- environment entries are literal, single-line values
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(entry.value)) return { error: "invalid" };
    const name = entry.name.toUpperCase();
    if (
      reserved.has(name) ||
      sensitive.some((word) => name.includes(word)) ||
      prefixes.some((prefix) => name.startsWith(prefix)) ||
      entry.value.includes("-----BEGIN") ||
      entry.value.includes("-----END")
    )
      return { error: "invalid" };
    try {
      const url = new URL(entry.value);
      if (url.username || url.password) return { error: "invalid" };
    } catch {
      /* Literal non-URL values are supported. */
    }
    total += new TextEncoder().encode(entry.name + entry.value).length;
    if (total > 16 * 1024) return { error: "invalid" };
    names.add(draft.shellKind === "powershell" ? name : entry.name);
  }
  if (
    draft.shellKind === "powershell" &&
    powershellEnvironmentCommandBytes(draft.environment) >= POWERSHELL_COMMAND_BUDGET
  ) {
    return { error: "powershell-budget" };
  }
  return {
    profile: {
      id: draft.id,
      revision: draft.revision,
      name: draft.name.trim(),
      defaults: {
        ...(draft.user ? { user: draft.user } : {}),
        ...(draft.port ? { port: Number(draft.port) } : {}),
        ...(draft.identityFile ? { identityFile: draft.identityFile } : {}),
        ...(draft.certificateFile ? { certificateFile: draft.certificateFile } : {}),
      },
      environment: draft.environment.map((entry) => ({ ...entry })),
      shellKind: draft.shellKind,
    },
  };
}

/** Specific form validation error, if any, before submit. */
export function sshGroupDraftError(draft: SshGroupDraft): SshGroupDraftError | undefined {
  return validateDraft(draft).error;
}

/** Friendly form checks only. Native policy and revision checks are authoritative. */
export function sshGroupProfileFromDraft(draft: SshGroupDraft): SshGroupDefaults | undefined {
  return validateDraft(draft).profile;
}
export const listSshGroupDefaults = () => invoke<SshGroupDefaults[]>("ssh_group_defaults_list");
export async function saveSshGroupDefaults(
  profile: SshGroupDefaults,
  expectedRevision: number | null,
) {
  const result = await invoke<SshGroupDefaults>("ssh_group_defaults_save", {
    profile,
    expectedRevision,
  });
  refreshServerInventory();
  return result;
}
export async function removeSshGroupDefaults(id: string, expectedRevision: number) {
  await invoke("ssh_group_defaults_remove", { id, expectedRevision });
  refreshServerInventory();
}
export const previewSshConfiguration = (
  connectionId: string,
  inheritance: SshInheritance | null,
  useSaved: boolean,
) =>
  invoke<SshConfigurationPreview>("server_ssh_configuration_preview", {
    connectionId,
    inheritance,
    useSaved,
  });
export async function setSshInheritance(
  connectionId: string,
  inheritance: SshInheritance | null,
  expectedInheritance: SshInheritance | null,
  expectedConfigurationDigest: string,
) {
  await invoke("server_ssh_inheritance_set", {
    connectionId,
    inheritance,
    expectedInheritance,
    expectedConfigurationDigest,
  });
  refreshServerInventory();
}

export type SshRuntimeConfiguration = Omit<SshConfigurationPreview["configuration"], "endpoint">;
/** Only native configuration metadata may explain an inherited review target. */
export function validSshRuntimeConfiguration(value: unknown): value is SshRuntimeConfiguration {
  if (!value || typeof value !== "object") return false;
  const configuration = value as SshRuntimeConfiguration;
  if (
    typeof configuration.digest !== "string" ||
    !/^[a-f0-9]{64}$/i.test(configuration.digest) ||
    !Array.isArray(configuration.environment) ||
    configuration.environment.length > 32 ||
    ![null, undefined, "posix", "powershell"].includes(configuration.shellKind) ||
    !configuration.provenance ||
    typeof configuration.provenance !== "object" ||
    Array.isArray(configuration.provenance) ||
    Object.keys(configuration.provenance).length > 64
  )
    return false;
  if (configuration.environment.length && !configuration.shellKind) return false;
  for (const entry of configuration.environment) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry.name) ||
      typeof entry.value !== "string" ||
      new TextEncoder().encode(entry.value).length > 4096
    )
      return false;
    // oxlint-disable-next-line no-control-regex -- native literal environment must stay single-line metadata
    if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(entry.value)) return false;
  }
  if (
    !sshGroupProfileFromDraft({
      id: "native-preview",
      revision: 0,
      name: "Native preview",
      user: "",
      port: "",
      identityFile: "",
      certificateFile: "",
      environment: configuration.environment,
      shellKind: configuration.shellKind ?? "posix",
    })
  )
    return false;
  return Object.values(configuration.provenance).every(
    (source) =>
      source &&
      ["connection", "default", "group"].includes(source.source) &&
      (source.source !== "group" ||
        (typeof source.groupId === "string" &&
          /^[a-zA-Z0-9._-]{1,200}$/.test(source.groupId) &&
          Number.isSafeInteger(source.revision) &&
          source.revision! >= 0)),
  );
}
