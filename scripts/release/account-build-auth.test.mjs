import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DESKTOP_ACCOUNT_ENV_VARS,
  formatDesktopAccountBuildSummary,
  validateDesktopAccountBuildEnv,
} from "./account-build-auth.mjs";

const CLERK_PROD = {
  BYCODA_ACCOUNT_API_URL: "https://api.bycoda.codes",
  BYCODA_CLERK_ISSUER: "https://clerk.bycoda.codes",
  BYCODA_CLERK_CLIENT_ID: "clerk_public_client_01",
};

const SUPABASE_PROD = {
  BYCODA_ACCOUNT_AUTH_PROVIDER: "supabase",
  BYCODA_ACCOUNT_API_URL: "https://api.bycoda.codes",
  BYCODA_SUPABASE_URL: "https://auth.bycoda.codes",
  BYCODA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_bycoda_prod_01",
};

const SUPABASE_STAGING = {
  BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER: "supabase",
  BYCODA_STAGING_ACCOUNT_API_URL: "https://api-staging.bycoda.codes",
  BYCODA_STAGING_SUPABASE_URL: "https://auth-staging.bycoda.codes",
  BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_bycoda_stage_01",
};

test("allows empty guest fork builds by default and rejects them when required", () => {
  const guest = validateDesktopAccountBuildEnv({});
  assert.equal(guest.mode, "guest");
  assert.equal(guest.selectedEnvironment, "production");
  assert.match(formatDesktopAccountBuildSummary(guest), /guest-only/);
  assert.throws(
    () => validateDesktopAccountBuildEnv({}, { requireConfigured: true }),
    /Account auth is required for production/,
  );
});

test("accepts valid Clerk, opt-in Supabase, and split production/staging builds", () => {
  const clerk = validateDesktopAccountBuildEnv(CLERK_PROD);
  assert.equal(clerk.mode, "configured");
  assert.equal(clerk.environments.production.provider, "clerk");
  assert.equal(clerk.environments.staging.configured, false);

  const supabase = validateDesktopAccountBuildEnv({
    ...SUPABASE_PROD,
    VITE_BYCODA_ACCOUNT_PORTAL_URL: "https://account.bycoda.codes",
  });
  assert.equal(supabase.mode, "configured");
  assert.equal(supabase.environments.production.provider, "supabase");
  assert.equal(supabase.portalConfigured, true);

  // Supabase inferred without explicit provider selector when Clerk is absent.
  const inferred = validateDesktopAccountBuildEnv({
    BYCODA_ACCOUNT_API_URL: "https://api.bycoda.codes",
    BYCODA_SUPABASE_URL: "https://auth.bycoda.codes",
    BYCODA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_bycoda_prod_01",
  });
  assert.equal(inferred.environments.production.provider, "supabase");

  // Production on Clerk while staging opts into Supabase.
  const split = validateDesktopAccountBuildEnv({
    ...CLERK_PROD,
    ...SUPABASE_STAGING,
    BYCODA_ACCOUNT_ENV: "staging",
  });
  assert.equal(split.selectedEnvironment, "staging");
  assert.equal(split.environments.production.provider, "clerk");
  assert.equal(split.environments.staging.provider, "supabase");
  assert.match(
    formatDesktopAccountBuildSummary(split),
    /default=staging \(production=clerk, staging=supabase\)/,
  );
});

test("fails closed on mixed Clerk and Supabase settings or unknown provider", () => {
  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...CLERK_PROD,
        BYCODA_SUPABASE_URL: "https://auth.bycoda.codes",
        BYCODA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_bycoda_prod_01",
      }),
    /mixed Clerk.*Supabase/,
  );

  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...SUPABASE_PROD,
        BYCODA_CLERK_ISSUER: "https://clerk.bycoda.codes",
      }),
    /BYCODA_ACCOUNT_AUTH_PROVIDER=supabase cannot be combined/,
  );

  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...CLERK_PROD,
        BYCODA_ACCOUNT_AUTH_PROVIDER: "clerk",
        BYCODA_SUPABASE_URL: "https://auth.bycoda.codes",
      }),
    /BYCODA_ACCOUNT_AUTH_PROVIDER=clerk cannot be combined/,
  );

  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...CLERK_PROD,
        BYCODA_ACCOUNT_AUTH_PROVIDER: "auth0",
      }),
    /unsupported BYCODA_ACCOUNT_AUTH_PROVIDER/,
  );

  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...CLERK_PROD,
        BYCODA_ACCOUNT_ENV: "canary",
      }),
    /BYCODA_ACCOUNT_ENV must be/,
  );
});

test("fails closed on missing required auth variables, bad origins, or non-publishable keys", () => {
  // Missing Clerk client id
  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        BYCODA_ACCOUNT_API_URL: "https://api.bycoda.codes",
        BYCODA_CLERK_ISSUER: "https://clerk.bycoda.codes",
      }),
    /missing BYCODA_CLERK_CLIENT_ID/,
  );

  // Missing Supabase publishable key
  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        BYCODA_ACCOUNT_AUTH_PROVIDER: "supabase",
        BYCODA_ACCOUNT_API_URL: "https://api.bycoda.codes",
        BYCODA_SUPABASE_URL: "https://auth.bycoda.codes",
      }),
    /missing BYCODA_SUPABASE_PUBLISHABLE_KEY/,
  );

  // Missing staging config when staging is explicitly selected
  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        ...CLERK_PROD,
        BYCODA_ACCOUNT_ENV: "staging",
      }),
    /BYCODA_ACCOUNT_ENV selects "staging"/,
  );

  // Portal URL configured without account auth
  assert.throws(
    () =>
      validateDesktopAccountBuildEnv({
        VITE_BYCODA_ACCOUNT_PORTAL_URL: "https://account.bycoda.codes",
      }),
    /VITE_BYCODA_ACCOUNT_PORTAL_URL is set/,
  );

  // Invalid Supabase origins (path, wildcard, loopback, http)
  for (const badUrl of [
    "https://auth.bycoda.codes/auth/v1",
    "https://*.bycoda.codes",
    "http://auth.bycoda.codes",
    "https://127.0.0.1:54321",
    "https://localhost",
    "https://user:pass@auth.bycoda.codes",
  ]) {
    assert.throws(
      () => validateDesktopAccountBuildEnv({ ...SUPABASE_PROD, BYCODA_SUPABASE_URL: badUrl }),
      /BYCODA_SUPABASE_URL must be a bare non-loopback/,
      badUrl,
    );
  }

  // Secret keys or legacy JWTs must never pass as Supabase publishable key
  for (const badKey of [
    "sb_secret_never_allow",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
    "sb_publishable_",
    "sb_publishable_has space",
  ]) {
    let message = "";
    try {
      validateDesktopAccountBuildEnv({
        ...SUPABASE_PROD,
        BYCODA_SUPABASE_PUBLISHABLE_KEY: badKey,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assert.match(message, /must be a public sb_publishable_\* key/, badKey);
    if (badKey !== "sb_publishable_") {
      assert.ok(!message.includes(badKey), "validator error must never echo key values");
    }
  }
});

test("desktop release workflow and packaging scripts forward all provider vars and validate before build", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/desktop-package.yml", import.meta.url),
    "utf8",
  );
  const jobBlock = (name) => {
    const match = new RegExp(
      `^  ${name}:\\r?\\n([\\s\\S]*?)(?=^  [a-zA-Z][a-zA-Z0-9-]*:|$(?![\\s\\S]))`,
      "m",
    ).exec(workflow);
    assert(match, `Missing ${name} job in desktop-package.yml`);
    return match[1];
  };

  const commonBuild = jobBlock("common-build");
  assert.match(commonBuild, /account-build-auth\.mjs/);
  assert.match(
    commonBuild,
    /VITE_BYCODA_ACCOUNT_PORTAL_URL:\s*\$\{\{\s*vars\.VITE_BYCODA_ACCOUNT_PORTAL_URL\s*\}\}/,
  );

  const pkg = jobBlock("package");
  const validateStepIdx = pkg.indexOf("account-build-auth.mjs");
  const signedBuildIdx = pkg.indexOf("Build signed updater package");
  const unsignedBuildIdx = pkg.indexOf("Build unsigned nightly package");
  assert(validateStepIdx > 0, "package job must validate account build auth");
  assert(validateStepIdx < signedBuildIdx, "validation must run before signed package build");
  assert(signedBuildIdx < unsignedBuildIdx, "expected signed build before unsigned build");

  const validateSection = pkg.slice(0, signedBuildIdx);
  const signedSection = pkg.slice(signedBuildIdx, unsignedBuildIdx);
  const unsignedSection = pkg.slice(unsignedBuildIdx);

  for (const varName of DESKTOP_ACCOUNT_ENV_VARS) {
    const pattern = new RegExp(`${varName}:\\s*\\$\\{\\{\\s*vars\\.${varName}\\s*\\}\\}`);
    assert.match(validateSection, pattern, `validate step missing ${varName}`);
    assert.match(signedSection, pattern, `signed build step missing ${varName}`);
    assert.match(unsignedSection, pattern, `unsigned build step missing ${varName}`);
  }

  for (const scriptPath of [
    "../build/build-windows.ps1",
    "../build/build-mac.sh",
    "../build/build-release-linux.py",
  ]) {
    const content = readFileSync(new URL(scriptPath, import.meta.url), "utf8");
    assert.match(
      content,
      /account-build-auth\.mjs/,
      `${scriptPath} must run account-build-auth.mjs`,
    );
  }
});
