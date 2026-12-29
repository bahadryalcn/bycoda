import { t } from "../../../shared/i18n";
import type { ServerRecord, SshEndpoint } from "./serverInventory";

export type TermiusHost = {
  sourceId: string;
  name: string;
  endpoint: SshEndpoint;
  group?: string | null;
  tags: string[];
  hasKey: boolean;
  needsPassword: boolean;
  requiresReview: boolean;
  warnings: string[];
};
export type TermiusPreview = { ticket: string; hosts: TermiusHost[]; warnings: string[] };
export type TermiusOutcome = { imported: number; skipped: number; keys: number };

const INCOMPLETE_SUFFIX = " Import may be incomplete. Scan Termius again before trying again.";

function termiusCause(message: string): string {
  const keychainMissing =
    /^The system keychain tool \(([^)]+)\) was not found, so the Termius local key could not be read\. Install it and try the import again\.$/.exec(
      message,
    );
  if (keychainMissing) {
    return t(
      "The system keychain tool ({p0}) was not found, so the Termius local key could not be read. Install it and try the import again.",
      { p0: keychainMissing[1]! },
    );
  }
  switch (message) {
    case "Proxy settings require review":
      return t("Proxy settings require review");
    case "Host chain requires review":
      return t("Host chain requires review");
    case "Agent forwarding is not imported":
      return t("Agent forwarding is not imported");
    case "Enter the server password when connecting":
      return t("Enter the server password when connecting");
    case "Saved passwords, port forwards and snippets are not imported.":
      return t("Saved passwords, port forwards and snippets are not imported.");
    case "Migration preview expired. Scan Termius again.":
      return t("Migration preview expired. Scan Termius again.");
    case "No Termius hosts found in this profile":
      return t("No Termius hosts found in this profile");
    case "Termius data changed after preview. Scan Termius again.":
      return t("Termius data changed after preview. Scan Termius again.");
    case "Termius data changed while reading. Close Termius and try again.":
      return t("Termius data changed while reading. Close Termius and try again.");
    case "Termius stores this record in an external file that this importer cannot read. No records were imported.":
      return t(
        "Termius stores this record in an external file that this importer cannot read. No records were imported.",
      );
    case "A compressed Termius record is invalid. No records were imported.":
      return t("A compressed Termius record is invalid. No records were imported.");
    case "Termius data not found. Choose its profile folder.":
      return t("Termius data not found. Choose its profile folder.");
    case "Invalid SSH endpoint; this record cannot be imported":
      return t("Invalid SSH endpoint; this record cannot be imported");
    case "Migration preview identity is already in use":
      return t("Migration preview identity is already in use");
    case "Migration import is already in progress":
      return t("Migration import is already in progress");
    case "Close another migration preview and try again":
      return t("Close another migration preview and try again");
    case "Select valid records from the migration preview":
      return t("Select valid records from the migration preview");
    case "Migration preview is busy":
      return t("Migration preview is busy");
    case "Termius contains an invalid server name":
      return t("Termius contains an invalid server name");
    case "Review proxy or host-chain settings before importing this record":
      return t("Review proxy or host-chain settings before importing this record");
    case "Connection store is locked":
      return t("Connection store is locked");
    case "Could not find application data":
      return t("Could not find application data");
    case "Server metadata is too large or invalid":
      return t("Server metadata is too large or invalid");
    case "Invalid SSH host or port":
      return t("Invalid SSH host or port");
    case "Invalid SSH username":
      return t("Invalid SSH username");
    case "Could not find the Termius profile folder":
      return t("Could not find the Termius profile folder");
    case "Could not read Termius data":
      return t("Could not read Termius data");
    case "Could not read Termius data. Close Termius and try again.":
      return t("Could not read Termius data. Close Termius and try again.");
    case "Termius data must not contain symbolic links":
      return t("Termius data must not contain symbolic links");
    case "Termius data exceeds the migration size limit":
      return t("Termius data exceeds the migration size limit");
    case "Termius record is nested too deeply":
      return t("Termius record is nested too deeply");
    case "Unsupported Termius record value. Update the migration reader.":
      return t("Unsupported Termius record value. Update the migration reader.");
    case "A Termius record could not be decoded. No records were imported.":
      return t("A Termius record could not be decoded. No records were imported.");
    case "Termius record has no stable identifier":
      return t("Termius record has no stable identifier");
    case "Invalid encrypted Termius field":
      return t("Invalid encrypted Termius field");
    case "Termius data could not be decrypted with this account's local key":
      return t("Termius data could not be decrypted with this account's local key");
    case "Invalid text in Termius data":
      return t("Invalid text in Termius data");
    case "Unsupported Termius encryption version. No records were imported.":
      return t("Unsupported Termius encryption version. No records were imported.");
    case "Invalid Termius local key":
      return t("Invalid Termius local key");
    case "Invalid SSH port in Termius":
      return t("Invalid SSH port in Termius");
    case "SSH key could not be linked":
      return t("SSH key could not be linked");
    case "Termius contains too many hosts for one migration":
      return t("Termius contains too many hosts for one migration");
    case "Termius local key is not a supported 32-byte key":
      return t("Termius local key is not a supported 32-byte key");
    case "Termius local key not found. Open Termius with this Windows account first.":
      return t("Termius local key not found. Open Termius with this Windows account first.");
    case "Invalid Termius local key record":
      return t("Invalid Termius local key record");
    case "The system keychain did not respond. Unlock it or answer its access prompt, then try the import again.":
      return t(
        "The system keychain did not respond. Unlock it or answer its access prompt, then try the import again.",
      );
    case "Termius local key was not available from the system keychain":
      return t("Termius local key was not available from the system keychain");
    case "SSH key destination must not be a link":
      return t("SSH key destination must not be a link");
    case "Could not inspect SSH key destination":
      return t("Could not inspect SSH key destination");
    case "Could not create the private SSH key folder":
      return t("Could not create the private SSH key folder");
    case "Could not protect the SSH key folder":
      return t("Could not protect the SSH key folder");
    case "Windows did not identify the SSH key owner in time. Try the import again.":
      return t("Windows did not identify the SSH key owner in time. Try the import again.");
    case "Could not identify the SSH key owner":
      return t("Could not identify the SSH key owner");
    case "Termius key is not a supported private key file":
      return t("Termius key is not a supported private key file");
    case "Could not save the imported SSH key":
      return t("Could not save the imported SSH key");
    case "Could not verify the existing imported SSH key":
      return t("Could not verify the existing imported SSH key");
    case "Imported SSH key destination already contains different data":
      return t("Imported SSH key destination already contains different data");
    default:
      return message;
  }
}

/** The desktop's own English sentences about a Termius scan, translated when this build knows
 * them; any other text is shown as the desktop sent it. */
export function termiusText(message: string): string {
  if (message.endsWith(INCOMPLETE_SUFFIX)) {
    const cause = message.slice(0, -INCOMPLETE_SUFFIX.length).trim();
    const translated = termiusCause(cause);
    return translated
      ? t("{p0} Import may be incomplete. Scan Termius again before trying again.", {
          p0: translated,
        })
      : t("Import may be incomplete. Scan Termius again before trying again.");
  }
  return termiusCause(message);
}

export function termiusDuplicate(host: TermiusHost, servers: ServerRecord[]) {
  return servers.some((server) => {
    let endpoint = server.effectiveSshEndpoint ?? server.sshEndpoint;
    if (!endpoint && server.machine?.ssh) {
      const ssh = server.machine.ssh;
      const index = ssh.target.lastIndexOf("@");
      endpoint = {
        host: index >= 0 ? ssh.target.slice(index + 1) : ssh.target,
        user: index >= 0 ? ssh.target.slice(0, index) : undefined,
        port: ssh.port ?? 22,
      };
    }
    return (
      endpoint?.host.toLowerCase() === host.endpoint.host.toLowerCase() &&
      (endpoint.user || undefined) === (host.endpoint.user || undefined) &&
      endpoint.port === host.endpoint.port
    );
  });
}

export const termiusNeedsReview = (host: TermiusHost) => host.requiresReview;
