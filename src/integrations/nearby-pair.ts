import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { bytesToBase64Url } from "./account-pair-crypto";

/**
 * Asking a computer on the same network or tailnet to connect, with no account service between
 * the two. Whoever sits in the middle must not be able to pick values until both screens show the
 * same six digits, so the requester first commits to its key and nonce, then the Host names its
 * own nonce and certificate pin, and only then are the key and nonce revealed. One attempt
 * therefore has a one in a million chance, and the digits cover the Host's certificate.
 */
export const NEARBY_PAIR_VERSION = 1 as const;
export const NEARBY_PAIR_TTL_MS = 120_000;
export const NEARBY_PAIR_PATH = "/desktop/nearby/";
/** A 32-byte value in base64url: ids, nonces, commitments and X25519 public keys. */
export const NEARBY_VALUE = /^[A-Za-z0-9_-]{43}$/;

export type NearbyPlatform = "windows" | "macos" | "linux";
/** What the Host answers to a commitment. */
export type NearbyStarted = {
  id: string;
  nonce: string;
  environmentId: string;
  caPin: string;
  expiresAt: string;
};
export type NearbyStatus =
  | { state: "pending" | "denied" | "expired" }
  | { state: "sealed"; desktopPublicKey: string; sealed: string };
/** A request waiting for the owner, as the Host lists it to its own desktop app. */
export type NearbyRequest = {
  id: string;
  name: string;
  platform: NearbyPlatform;
  /** The private address the request came from. */
  address: string;
  code: string;
  publicKey: string;
  createdAt: string;
  expiresAt: string;
};

const digest = (label: string, parts: string[]) =>
  sha256(utf8ToBytes([label, ...parts].join("\n")));

/** Binds the requester to a key and nonce before the Host names its own nonce. */
export function nearbyCommitment(publicKey: string, nonce: string): string {
  return bytesToBase64Url(digest("bycoda-nearby-commit-v1", [publicKey, nonce]));
}

/** The six digits both screens show. Every input is fixed before the last one is revealed. */
export function nearbyCode(
  host: Pick<NearbyStarted, "id" | "nonce" | "environmentId" | "caPin">,
  requester: { publicKey: string; nonce: string },
): string {
  const bytes = digest("bycoda-nearby-code-v1", [
    host.id,
    host.nonce,
    host.environmentId,
    host.caPin,
    requester.publicKey,
    requester.nonce,
  ]);
  const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  return String(value % 1_000_000).padStart(6, "0");
}

/** Binds the sealed answer to this request and Host. */
export const nearbyAad = (id: string, environmentId: string): string =>
  `bycoda-nearby|${id}|${environmentId}`;
