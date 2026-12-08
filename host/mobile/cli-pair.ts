import { deviceProofThumbprint, parseDeviceProofJwk } from "../../src/integrations/device-proof";
import type { DeviceProofBinding, DeviceReplacement } from "../security/device-proof";

export type PairCommand = {
  name: string;
  localDesktop: boolean;
  proofKey?: DeviceProofBinding;
  replacement?: DeviceReplacement;
};

const publicKey = (
  args: readonly string[],
  option: (name: string, fallback: string) => string,
  name: string,
) => {
  if (!args.includes(`--${name}`)) return undefined;
  const jwk = parseDeviceProofJwk({ kty: "OKP", crv: "Ed25519", x: option(name, "") });
  if (!jwk) throw new Error(`--${name} must be a base64url Ed25519 public key (32 bytes)`);
  return { jkt: deviceProofThumbprint(jwk), x: jwk.x };
};

/**
 * The `pair` command's options. The launcher binds its machine credential to the key it keeps
 * next to it (`--proof-key`). A desktop that pairs again over SSH names the key of the credential
 * it already holds (`--replaces-key`); the Host retires that credential once the new one is saved
 * and in use (`HostStore.completeDeviceReplacement`). Whoever runs this command already controls
 * the Host's data, so the public key needs no signature here. The Host's own desktop credential
 * (`--local-sync`) is never a replacement.
 */
export function parsePairCommand(
  args: readonly string[],
  option: (name: string, fallback: string) => string,
): PairCommand {
  const localDesktop = args.includes("--local-sync");
  const proofKey = publicKey(args, option, "proof-key");
  const replaces = publicKey(args, option, "replaces-key");
  if (replaces && !proofKey) throw new Error("--replaces-key requires --proof-key");
  if (replaces && localDesktop) throw new Error("--replaces-key cannot be used with --local-sync");
  return {
    name: option("name", "Desktop"),
    localDesktop,
    ...(proofKey ? { proofKey } : {}),
    ...(replaces && proofKey && replaces.jkt !== proofKey.jkt
      ? { replacement: { jkt: replaces.jkt } }
      : {}),
  };
}
