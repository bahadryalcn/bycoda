/**
 * Validates desktop release build account auth variables before compiling web or native packages.
 * Mirrors `src-tauri/src/account/config.rs` release rules so mixed, incomplete, or invalid
 * Clerk / opt-in Supabase configurations fail fast in CI and local release packaging.
 */
import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const SUPABASE_KEY_RE = /^sb_publishable_[A-Za-z0-9_-]+$/;
const SUPABASE_KEY_MAX_LEN = 256;
const CLERK_CLIENT_ID_MAX_LEN = 200;

export const DESKTOP_ACCOUNT_ENV_VARS = Object.freeze([
  "BYCODA_ACCOUNT_ENV",
  "BYCODA_ACCOUNT_AUTH_PROVIDER",
  "BYCODA_CLERK_ISSUER",
  "BYCODA_CLERK_CLIENT_ID",
  "BYCODA_SUPABASE_URL",
  "BYCODA_SUPABASE_PUBLISHABLE_KEY",
  "BYCODA_ACCOUNT_API_URL",
  "BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER",
  "BYCODA_STAGING_CLERK_ISSUER",
  "BYCODA_STAGING_CLERK_CLIENT_ID",
  "BYCODA_STAGING_SUPABASE_URL",
  "BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY",
  "BYCODA_STAGING_ACCOUNT_API_URL",
  "VITE_BYCODA_ACCOUNT_PORTAL_URL",
]);

const ENV_SPEC = {
  production: {
    authProvider: "BYCODA_ACCOUNT_AUTH_PROVIDER",
    apiUrl: "BYCODA_ACCOUNT_API_URL",
    clerkIssuer: "BYCODA_CLERK_ISSUER",
    clerkClientId: "BYCODA_CLERK_CLIENT_ID",
    supabaseUrl: "BYCODA_SUPABASE_URL",
    supabasePublishableKey: "BYCODA_SUPABASE_PUBLISHABLE_KEY",
  },
  staging: {
    authProvider: "BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER",
    apiUrl: "BYCODA_STAGING_ACCOUNT_API_URL",
    clerkIssuer: "BYCODA_STAGING_CLERK_ISSUER",
    clerkClientId: "BYCODA_STAGING_CLERK_CLIENT_ID",
    supabaseUrl: "BYCODA_STAGING_SUPABASE_URL",
    supabasePublishableKey: "BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY",
  },
};

function readTrimmed(env, key) {
  const raw = env?.[key];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isAsciiGraphic(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function isValidReleaseOrigin(raw, { requireBarePath = false } = {}) {
  if (!raw || raw.includes("*")) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (!parsed.hostname || LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (requireBarePath && parsed.pathname !== "/" && parsed.pathname !== "") return false;
  return true;
}

function isValidSupabasePublishableKey(value) {
  return Boolean(value && value.length <= SUPABASE_KEY_MAX_LEN && SUPABASE_KEY_RE.test(value));
}

function isValidClerkClientId(value) {
  return Boolean(value && value.length <= CLERK_CLIENT_ID_MAX_LEN && isAsciiGraphic(value));
}

function validateOneEnvironment(env, envName, spec) {
  const authProvider = readTrimmed(env, spec.authProvider);
  const apiUrl = readTrimmed(env, spec.apiUrl);
  const clerkIssuer = readTrimmed(env, spec.clerkIssuer);
  const clerkClientId = readTrimmed(env, spec.clerkClientId);
  const supabaseUrl = readTrimmed(env, spec.supabaseUrl);
  const supabaseKey = readTrimmed(env, spec.supabasePublishableKey);

  const hasClerk = Boolean(clerkIssuer || clerkClientId);
  const hasSupabase = Boolean(supabaseUrl || supabaseKey);
  const hasAny = Boolean(authProvider || apiUrl || hasClerk || hasSupabase);

  if (!hasAny) {
    return { configured: false, provider: null, errors: [] };
  }

  const errors = [];
  let provider = null;
  if (authProvider !== null) {
    if (authProvider === "clerk") {
      provider = "clerk";
      if (hasSupabase) {
        errors.push(
          `${envName}: ${spec.authProvider}=clerk cannot be combined with ${spec.supabaseUrl} or ${spec.supabasePublishableKey}.`,
        );
      }
    } else if (authProvider === "supabase") {
      provider = "supabase";
      if (hasClerk) {
        errors.push(
          `${envName}: ${spec.authProvider}=supabase cannot be combined with ${spec.clerkIssuer} or ${spec.clerkClientId}.`,
        );
      }
    } else {
      errors.push(
        `${envName}: unsupported ${spec.authProvider} value (expected "clerk" or "supabase").`,
      );
      return { configured: false, provider: null, errors };
    }
  } else if (hasClerk && hasSupabase) {
    errors.push(
      `${envName}: mixed Clerk (${spec.clerkIssuer}/${spec.clerkClientId}) and Supabase (${spec.supabaseUrl}/${spec.supabasePublishableKey}) auth settings.`,
    );
    return { configured: false, provider: null, errors };
  } else if (hasSupabase) {
    provider = "supabase";
  } else {
    provider = "clerk";
  }

  if (provider === "clerk") {
    if (!apiUrl) errors.push(`${envName}: missing ${spec.apiUrl}.`);
    else if (!isValidReleaseOrigin(apiUrl)) {
      errors.push(`${envName}: ${spec.apiUrl} must be a non-loopback https:// origin.`);
    }
    if (!clerkIssuer) errors.push(`${envName}: missing ${spec.clerkIssuer}.`);
    else if (!isValidReleaseOrigin(clerkIssuer)) {
      errors.push(`${envName}: ${spec.clerkIssuer} must be a non-loopback https:// origin.`);
    }
    if (!clerkClientId) errors.push(`${envName}: missing ${spec.clerkClientId}.`);
    else if (!isValidClerkClientId(clerkClientId)) {
      errors.push(
        `${envName}: ${spec.clerkClientId} contains invalid characters or exceeds limit.`,
      );
    }
  } else if (provider === "supabase") {
    if (!apiUrl) errors.push(`${envName}: missing ${spec.apiUrl}.`);
    else if (!isValidReleaseOrigin(apiUrl, { requireBarePath: true })) {
      errors.push(
        `${envName}: ${spec.apiUrl} must be a bare non-loopback https:// origin without path or wildcard.`,
      );
    }
    if (!supabaseUrl) errors.push(`${envName}: missing ${spec.supabaseUrl}.`);
    else if (!isValidReleaseOrigin(supabaseUrl, { requireBarePath: true })) {
      errors.push(
        `${envName}: ${spec.supabaseUrl} must be a bare non-loopback https:// origin without /auth/v1, path, or wildcard.`,
      );
    }
    if (!supabaseKey) errors.push(`${envName}: missing ${spec.supabasePublishableKey}.`);
    else if (!isValidSupabasePublishableKey(supabaseKey)) {
      errors.push(
        `${envName}: ${spec.supabasePublishableKey} must be a public sb_publishable_* key (not a secret key or legacy JWT).`,
      );
    }
  }

  return { configured: errors.length === 0, provider, errors };
}

/**
 * Validates desktop account build variables for release packaging.
 * Throws an Error summarizing every failure without echoing key values.
 */
export function validateDesktopAccountBuildEnv(env = process.env, options = {}) {
  const { requireConfigured = false } = options;
  const errors = [];

  const rawEnvSelector = readTrimmed(env, "BYCODA_ACCOUNT_ENV");
  let selectedEnvironment = "production";
  if (rawEnvSelector !== null) {
    if (rawEnvSelector !== "production" && rawEnvSelector !== "staging") {
      errors.push(`BYCODA_ACCOUNT_ENV must be "production" or "staging" when set.`);
    } else {
      selectedEnvironment = rawEnvSelector;
    }
  }

  const portalUrl = readTrimmed(env, "VITE_BYCODA_ACCOUNT_PORTAL_URL");
  if (portalUrl !== null && !isValidReleaseOrigin(portalUrl, { requireBarePath: true })) {
    errors.push(
      `VITE_BYCODA_ACCOUNT_PORTAL_URL must be a bare non-loopback https:// origin without path or wildcard.`,
    );
  }

  const production = validateOneEnvironment(env, "production", ENV_SPEC.production);
  const staging = validateOneEnvironment(env, "staging", ENV_SPEC.staging);
  errors.push(...production.errors, ...staging.errors);

  const environments = {
    production: { configured: production.configured, provider: production.provider },
    staging: { configured: staging.configured, provider: staging.provider },
  };
  const anyConfigured = production.configured || staging.configured;

  if (rawEnvSelector !== null && !environments[selectedEnvironment].configured) {
    errors.push(
      `BYCODA_ACCOUNT_ENV selects "${selectedEnvironment}", but ${selectedEnvironment} account auth variables are missing.`,
    );
  }
  if (portalUrl !== null && !environments[selectedEnvironment].configured) {
    errors.push(
      `VITE_BYCODA_ACCOUNT_PORTAL_URL is set, but ${selectedEnvironment} account auth variables are missing.`,
    );
  }
  if (requireConfigured && !environments[selectedEnvironment].configured) {
    errors.push(
      `Account auth is required for ${selectedEnvironment}, but no valid provider configuration was supplied.`,
    );
  }

  if (errors.length > 0) {
    throw new Error(`Invalid desktop account build auth settings:\n- ${errors.join("\n- ")}`);
  }

  return {
    mode: anyConfigured ? "configured" : "guest",
    selectedEnvironment,
    portalConfigured: portalUrl !== null,
    environments,
  };
}

export function formatDesktopAccountBuildSummary(result) {
  if (result.mode === "guest") {
    return "Desktop account auth: guest-only (no account variables configured).";
  }
  const describe = (name) => {
    const info = result.environments[name];
    return info.configured ? `${name}=${info.provider}` : `${name}=unconfigured`;
  };
  return `Desktop account auth: default=${result.selectedEnvironment} (${describe("production")}, ${describe("staging")}).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Set(process.argv.slice(2));
  try {
    const result = validateDesktopAccountBuildEnv(process.env, {
      requireConfigured: args.has("--require-configured"),
    });
    const summary = formatDesktopAccountBuildSummary(result);
    console.log(summary);
    if (args.has("--github-summary") && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, "utf8");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
