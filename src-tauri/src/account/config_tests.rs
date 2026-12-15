use super::config::*;
use super::error::{AccountError, ErrorKind};
use std::collections::HashMap;

fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let map: HashMap<String, String> = pairs
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect();
    move |name| map.get(name).cloned()
}

fn both() -> Compiled {
    Compiled {
        environment: None,
        production: EnvValues {
            auth_provider: None,
            api_url: Some("https://api.prod.test"),
            issuer: Some("https://clerk.prod.test"),
            client_id: Some("prod-client"),
            supabase_url: None,
            supabase_publishable_key: None,
        },
        staging: EnvValues {
            auth_provider: None,
            api_url: Some("https://api.stage.test"),
            issuer: Some("https://clerk.stage.test"),
            client_id: Some("stage-client"),
            supabase_url: None,
            supabase_publishable_key: None,
        },
    }
}

fn both_supabase() -> Compiled {
    Compiled {
        environment: None,
        production: EnvValues {
            auth_provider: Some("supabase"),
            api_url: Some("https://api.prod.test"),
            issuer: None,
            client_id: None,
            supabase_url: Some("https://auth.prod.test"),
            supabase_publishable_key: Some("sb_publishable_prod_key_01"),
        },
        staging: EnvValues {
            auth_provider: Some("supabase"),
            api_url: Some("https://api.stage.test"),
            issuer: None,
            client_id: None,
            supabase_url: Some("https://auth.stage.test"),
            supabase_publishable_key: Some("sb_publishable_stage_key_01"),
        },
    }
}

fn kind(result: Result<Config, AccountError>) -> ErrorKind {
    result.unwrap_err().kind
}

#[test]
fn nothing_compiled_in_means_not_configured() {
    for debug in [true, false] {
        assert_eq!(
            kind(resolve_from(env(&[]), Compiled::default(), debug)),
            ErrorKind::NotConfigured
        );
    }
}

#[test]
fn compiled_production_values_are_used() {
    let config = resolve_from(env(&[]), both(), false).unwrap();
    assert_eq!(config.api_base_url, "https://api.prod.test");
    assert_eq!(config.issuer, "https://clerk.prod.test");
    assert_eq!(config.environment, Environment::Production);
    assert_eq!(config.require_client_id().ok(), Some("prod-client"));
}

#[test]
fn a_missing_value_of_the_selected_environment_is_not_configured() {
    let mut compiled = both();
    compiled.production.client_id = None;
    assert_eq!(
        kind(resolve_from(env(&[]), compiled, false)),
        ErrorKind::NotConfigured
    );
    let mut compiled = both();
    compiled.staging = EnvValues::default();
    let selected = env(&[("BYCODA_ACCOUNT_ENV", "staging")]);
    assert_eq!(
        kind(resolve_from(selected, compiled, false)),
        ErrorKind::NotConfigured
    );
}

#[test]
fn runtime_selector_picks_staging_values_in_release() {
    let config = resolve_from(env(&[("BYCODA_ACCOUNT_ENV", "staging")]), both(), false).unwrap();
    assert_eq!(config.environment, Environment::Staging);
    assert_eq!(config.api_base_url, "https://api.stage.test");
    assert_eq!(config.issuer, "https://clerk.stage.test");
    assert_eq!(config.client_id.as_deref(), Some("stage-client"));
}

#[test]
fn compiled_selector_is_the_default() {
    let compiled = Compiled {
        environment: Some("staging"),
        ..both()
    };
    let config = resolve_from(env(&[]), compiled, false).unwrap();
    assert_eq!(config.environment, Environment::Staging);
}

#[test]
fn debug_runtime_overrides_win_over_compiled() {
    let config = resolve_from(
        env(&[
            ("BYCODA_ACCOUNT_ENV", "staging"),
            ("BYCODA_STAGING_ACCOUNT_API_URL", "https://override.test/"),
            ("BYCODA_STAGING_CLERK_CLIENT_ID", " runtime-id "),
        ]),
        both(),
        true,
    )
    .unwrap();
    assert_eq!(config.api_base_url, "https://override.test");
    assert_eq!(config.client_id.as_deref(), Some("runtime-id"));
}

#[test]
fn debug_runtime_values_work_without_compiled_ones() {
    let config = resolve_from(
        env(&[
            ("BYCODA_ACCOUNT_API_URL", "http://127.0.0.1:8787"),
            ("BYCODA_CLERK_ISSUER", "https://clerk.local.test"),
            ("BYCODA_CLERK_CLIENT_ID", "local-id"),
        ]),
        Compiled::default(),
        true,
    )
    .unwrap();
    assert_eq!(config.api_base_url, "http://127.0.0.1:8787");
}

#[test]
fn insecure_or_malformed_origins_are_not_configured() {
    for bad in [
        "http://api.example.com",
        "ftp://x",
        "not a url",
        "https://x/?q=1",
    ] {
        let result = resolve_from(env(&[("BYCODA_ACCOUNT_API_URL", bad)]), both(), true);
        assert_eq!(kind(result), ErrorKind::NotConfigured, "{bad}");
    }
    assert!(valid_origin("http://127.0.0.1:8787").is_some());
}

#[test]
fn keychain_account_is_scoped_to_the_issuer() {
    let production = resolve_from(env(&[]), both(), false).unwrap();
    let staging = resolve_from(env(&[("BYCODA_ACCOUNT_ENV", "staging")]), both(), false).unwrap();
    assert_ne!(production.keychain_account(), staging.keychain_account());
}

#[test]
fn release_builds_ignore_runtime_endpoint_overrides() {
    let config = resolve_from(
        env(&[
            ("BYCODA_CLERK_ISSUER", "https://evil.example"),
            ("BYCODA_ACCOUNT_API_URL", "https://evil.example"),
            ("BYCODA_CLERK_CLIENT_ID", "evil-id"),
        ]),
        both(),
        false,
    )
    .unwrap();
    assert_eq!(config.api_base_url, "https://api.prod.test");
    assert_eq!(config.issuer, "https://clerk.prod.test");
    assert_eq!(config.client_id.as_deref(), Some("prod-client"));
    let staging = resolve_from(
        env(&[
            ("BYCODA_ACCOUNT_ENV", "staging"),
            ("BYCODA_STAGING_ACCOUNT_API_URL", "https://evil.example"),
        ]),
        both(),
        false,
    )
    .unwrap();
    assert_eq!(staging.api_base_url, "https://api.stage.test");
}

#[test]
fn supabase_opt_in_resolves_product_issuer_and_isolates_keychain_and_storage() {
    let prod = resolve_from(env(&[]), both_supabase(), false).unwrap();
    assert_eq!(prod.auth_provider(), AuthProviderKind::Supabase);
    assert_eq!(prod.api_base_url, "https://api.prod.test");
    assert_eq!(prod.issuer, "https://auth.prod.test/auth/v1");
    assert_eq!(prod.client_id, None);
    assert_eq!(
        prod.supabase(),
        Some((
            "https://auth.prod.test",
            "https://auth.prod.test/auth/v1",
            "sb_publishable_prod_key_01",
        ))
    );

    let staging = resolve_from(
        env(&[("BYCODA_ACCOUNT_ENV", "staging")]),
        both_supabase(),
        false,
    )
    .unwrap();
    assert_eq!(staging.auth_provider(), AuthProviderKind::Supabase);
    assert_eq!(staging.issuer, "https://auth.stage.test/auth/v1");

    let clerk = resolve_from(env(&[]), both(), false).unwrap();
    assert_eq!(clerk.auth_provider(), AuthProviderKind::Clerk);
    assert_eq!(clerk.renderer_storage_scope(), None);
    assert!(prod.renderer_storage_scope().is_some());
    assert_ne!(prod.keychain_account(), clerk.keychain_account());
    assert_ne!(prod.keychain_account(), staging.keychain_account());
    assert_ne!(
        prod.renderer_storage_scope(),
        staging.renderer_storage_scope()
    );
}

#[test]
fn supabase_opt_in_works_without_explicit_provider_when_clerk_is_absent() {
    let config = resolve_from(
        env(&[
            ("BYCODA_ACCOUNT_API_URL", "https://api.bycoda.test"),
            ("BYCODA_SUPABASE_URL", "https://auth.bycoda.test/"),
            ("BYCODA_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_abc_123"),
        ]),
        Compiled::default(),
        true,
    )
    .unwrap();
    assert_eq!(config.auth_provider(), AuthProviderKind::Supabase);
    assert_eq!(config.issuer, "https://auth.bycoda.test/auth/v1");
}

#[test]
fn wrong_provider_and_mixed_provider_configs_fail_closed() {
    // Unknown provider selector fails closed.
    assert_eq!(
        kind(resolve_from(
            env(&[("BYCODA_ACCOUNT_AUTH_PROVIDER", "auth0")]),
            both(),
            true,
        )),
        ErrorKind::NotConfigured
    );

    // Mixing Clerk and Supabase settings without selector fails closed.
    assert_eq!(
        kind(resolve_from(
            env(&[
                ("BYCODA_SUPABASE_URL", "https://auth.prod.test"),
                (
                    "BYCODA_SUPABASE_PUBLISHABLE_KEY",
                    "sb_publishable_prod_key_01"
                ),
            ]),
            both(),
            true,
        )),
        ErrorKind::NotConfigured
    );

    // Explicit supabase selector with Clerk vars still present fails closed.
    assert_eq!(
        kind(resolve_from(
            env(&[
                ("BYCODA_ACCOUNT_AUTH_PROVIDER", "supabase"),
                ("BYCODA_SUPABASE_URL", "https://auth.prod.test"),
                (
                    "BYCODA_SUPABASE_PUBLISHABLE_KEY",
                    "sb_publishable_prod_key_01"
                ),
            ]),
            both(),
            true,
        )),
        ErrorKind::NotConfigured
    );

    // Explicit clerk selector with Supabase vars present fails closed.
    assert_eq!(
        kind(resolve_from(
            env(&[
                ("BYCODA_ACCOUNT_AUTH_PROVIDER", "clerk"),
                ("BYCODA_CLERK_ISSUER", "https://clerk.prod.test"),
                ("BYCODA_CLERK_CLIENT_ID", "prod-client"),
            ]),
            both_supabase(),
            true,
        )),
        ErrorKind::NotConfigured
    );

    // Incomplete Supabase config never silently falls back to Clerk.
    assert_eq!(
        kind(resolve_from(
            env(&[
                ("BYCODA_ACCOUNT_API_URL", "https://api.prod.test"),
                ("BYCODA_SUPABASE_URL", "https://auth.prod.test"),
            ]),
            Compiled::default(),
            true,
        )),
        ErrorKind::NotConfigured
    );
}

#[test]
fn invalid_supabase_urls_and_keys_are_rejected() {
    for bad_url in [
        "http://auth.example.com",
        "https://auth.example.com/auth/v1",
        "https://auth.example.com/custom",
        "https://user:pass@auth.example.com",
        "https://auth.example.com/?x=1",
        "https://auth.example.com/#frag",
        "https://*.example.com",
        "http://127.0.0.1/no-port",
    ] {
        let result = resolve_from(
            env(&[
                ("BYCODA_ACCOUNT_AUTH_PROVIDER", "supabase"),
                ("BYCODA_ACCOUNT_API_URL", "https://api.prod.test"),
                ("BYCODA_SUPABASE_URL", bad_url),
                ("BYCODA_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_valid_01"),
            ]),
            Compiled::default(),
            true,
        );
        assert_eq!(kind(result), ErrorKind::NotConfigured, "{bad_url}");
    }

    // Release builds reject loopback origins for Supabase even over HTTPS or HTTP.
    for loopback in [
        "http://127.0.0.1:54321",
        "https://127.0.0.1:54321",
        "https://localhost",
    ] {
        let mut compiled = both_supabase();
        compiled.production.supabase_url = Some(loopback);
        assert_eq!(
            kind(resolve_from(env(&[]), compiled, false)),
            ErrorKind::NotConfigured,
            "{loopback}"
        );
    }

    // Debug builds allow http://127.0.0.1:<port> for isolated local fixtures.
    assert!(valid_supabase_origin("http://127.0.0.1:54321", true).is_some());

    // Only sb_publishable_* keys are accepted.
    for bad_key in [
        "sb_publishable_",
        "sb_secret_not_allowed",
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
        "sb_publishable_has space",
        "sb_publishable_bad.char",
        "anon_key",
    ] {
        let result = resolve_from(
            env(&[
                ("BYCODA_ACCOUNT_AUTH_PROVIDER", "supabase"),
                ("BYCODA_ACCOUNT_API_URL", "https://api.prod.test"),
                ("BYCODA_SUPABASE_URL", "https://auth.prod.test"),
                ("BYCODA_SUPABASE_PUBLISHABLE_KEY", bad_key),
            ]),
            Compiled::default(),
            true,
        );
        assert_eq!(kind(result), ErrorKind::NotConfigured, "{bad_key}");
    }
}

#[test]
fn staging_can_opt_into_supabase_while_production_stays_on_clerk() {
    let mixed_envs = Compiled {
        environment: None,
        production: both().production,
        staging: both_supabase().staging,
    };
    let prod = resolve_from(env(&[]), mixed_envs, false).unwrap();
    let staging =
        resolve_from(env(&[("BYCODA_ACCOUNT_ENV", "staging")]), mixed_envs, false).unwrap();
    assert_eq!(prod.auth_provider(), AuthProviderKind::Clerk);
    assert_eq!(staging.auth_provider(), AuthProviderKind::Supabase);
    assert_ne!(prod.keychain_account(), staging.keychain_account());
    assert_eq!(prod.renderer_storage_scope(), None);
    assert!(staging.renderer_storage_scope().is_some());
}
