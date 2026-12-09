import type { PullRequestCheck } from "../../src/shared/model/host-contracts/pull-requests";
import { parsePullRequestUrl } from "./pull-request-ref";

/** Schema helpers and enforced input checks shared by the agent's pull request tools. The JSON
 * schemas are advisory for the model; the parsers here are the checks the Host relies on. */

export const toolObject = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const TARGET_SCHEMA = {
  number: { type: "integer", minimum: 1, maximum: 999999999 },
  url: { type: "string", minLength: 1, maxLength: 500 },
};

export type TargetInput = { number?: number; url?: string };

/** Validates the target input: `number`, a github.com pull request `url`, or neither. */
export function parsePullRequestTarget(input: Record<string, unknown>): TargetInput {
  const parsed: TargetInput = {};
  if (input.number !== undefined) {
    if (
      typeof input.number !== "number" ||
      !Number.isSafeInteger(input.number) ||
      input.number < 1 ||
      input.number > 999999999
    )
      throw new Error("number must be a positive integer.");
    parsed.number = input.number;
  }
  if (input.url !== undefined) {
    if (typeof input.url !== "string" || !input.url || input.url.length > 500)
      throw new Error("url must be a string of at most 500 characters.");
    const link = parsePullRequestUrl(input.url);
    if (!link) throw new Error("url must be a github.com pull request link.");
    if (parsed.number !== undefined && parsed.number !== link.number)
      throw new Error("number does not match url.");
    parsed.url = input.url;
  }
  return parsed;
}

/** A string field of at most `max` UTF-16 units; `required` also refuses blank text. */
export function textField(
  input: Record<string, unknown>,
  key: string,
  max: number,
  required = false,
): string | undefined {
  const value = input[key];
  if (value === undefined) {
    if (required) throw new Error(`${key} is required.`);
    return undefined;
  }
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new Error(`${key} must be text of at most ${max} characters.`);
  if (required && !value.trim()) throw new Error(`${key} must not be empty.`);
  return value;
}

export function booleanField(input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key];
  if (value !== undefined && typeof value !== "boolean")
    throw new Error(`${key} must be true or false.`);
  return value;
}

export function enumField<T extends string>(
  input: Record<string, unknown>,
  key: string,
  values: readonly T[],
): T | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(values as readonly string[]).includes(value))
    throw new Error(`${key} must be one of: ${values.join(", ")}.`);
  return value as T;
}

export function integerField(
  input: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`${key} must be an integer from ${min} to ${max}.`);
  return value;
}

/** Distinct non-empty strings, at most `maxItems` of at most `maxLength` each. */
export function stringListField(
  input: Record<string, unknown>,
  key: string,
  maxItems: number,
  maxLength = 200,
): string[] | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > maxItems ||
    !value.every((item) => typeof item === "string" && item.trim() && item.length <= maxLength)
  )
    throw new Error(`${key} must list 1 to ${maxItems} names of at most ${maxLength} characters.`);
  return [...new Set(value as string[])];
}

export const HEAD_SHA_SCHEMA = { type: "string", pattern: "^[0-9a-fA-F]{40}$" };

/** The 40-hex head commit the agent looked at, lower case. */
export function headShaField(input: Record<string, unknown>, key = "expectedHeadSha"): string {
  const value = input[key];
  if (typeof value !== "string" || !/^[0-9a-f]{40}$/i.test(value))
    throw new Error(
      `${key} must be the 40-character head commit from pullRequests.read (headSha).`,
    );
  return value.toLowerCase();
}

const FAILED = new Set<PullRequestCheck["status"]>(["failure", "cancelled"]);

/**
 * The check `wanted` names: its id, else its name or `workflow / name` (case-insensitive),
 * preferring a failed one when names repeat. Without `wanted`, the first failed check.
 */
export function findCheck(
  checks: readonly PullRequestCheck[],
  wanted: string | undefined,
): PullRequestCheck | undefined {
  if (wanted === undefined) return checks.find((check) => FAILED.has(check.status));
  const byId = checks.find((check) => check.id === wanted);
  if (byId) return byId;
  const name = wanted.trim().toLowerCase();
  const matches = checks.filter(
    (check) =>
      check.name.toLowerCase() === name ||
      (check.workflow !== undefined && `${check.workflow} / ${check.name}`.toLowerCase() === name),
  );
  return matches.find((check) => FAILED.has(check.status)) ?? matches[0];
}

/** Names of the checks an agent can pass back, for an error that found none. */
export function checkNames(checks: readonly PullRequestCheck[]): string {
  const names = checks.slice(0, 20).map((check) => check.name);
  return names.length ? names.join(", ") : "none";
}
