//! Account endpoints and public auth client configuration. Nothing here is secret: both the
//! Clerk OAuth client and the opt-in Bycoda Supabase GoTrue publishable key are public values,
//! and no deployment value is hard-coded in the source. The build supplies them with
//! `option_env!`; a build without them has no account (`not_configured`) and runs as a guest.
//!
//! Default provider (Clerk OIDC):
//! - Production: `BYCODA_CLERK_ISSUER`, `BYCODA_CLERK_CLIENT_ID`, `BYCODA_ACCOUNT_API_URL`
//! - Staging: `BYCODA_STAGING_CLERK_ISSUER`, `BYCODA_STAGING_CLERK_CLIENT_ID`,
//!   `BYCODA_STAGING_ACCOUNT_API_URL`
//!
//! Opt-in Bycoda product Supabase GoTrue (`/auth/v1`):
//! - Production: `BYCODA_SUPABASE_URL`, `BYCODA_SUPABASE_PUBLISHABLE_KEY`,
//!   `BYCODA_ACCOUNT_API_URL` (optionally `BYCODA_ACCOUNT_AUTH_PROVIDER=supabase`)
//! - Staging: `BYCODA_STAGING_SUPABASE_URL`, `BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY`,
//!   `BYCODA_STAGING_ACCOUNT_API_URL` (optionally `BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER=supabase`)
//!
//! Mixing Clerk and Supabase settings or selecting an unknown provider fails closed
//! (`not_configured`). `BYCODA_ACCOUNT_ENV=staging` selects staging. Debug builds let a runtime
//! variable of the same name win; release builds read only `BYCODA_ACCOUNT_ENV` at runtime.
use super::error::AccountError;
use serde::Serialize;

pub(crate) const SCOPES: &str = "profile email offline_access";
const SUPABASE_KEY_PREFIX: &str = "sb_publishable_";
const SUPABASE_KEY_MAX_LEN: usize = 256;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AuthProviderKind {
    Clerk,
    Supabase,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProviderConfig {
    Clerk {
        issuer: String,
        client_id: String,
    },
    Supabase {
        /// Bare gateway origin without `/auth/v1` or trailing slash.
        url: String,
        /// Derived product-scoped GoTrue issuer `{url}/auth/v1`.
        issuer: String,
        /// Public `sb_publishable_*` gateway key.
        publishable_key: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Config {
    pub api_base_url: String,
    pub issuer: String,
    /// Set for Clerk OIDC; `None` for Supabase GoTrue.
    pub client_id: Option<String>,
    pub provider: ProviderConfig,
    pub environment: Environment,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Environment {
    Production,
    Staging,
}

impl Environment {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Production => "production",
            Self::Staging => "staging",
        }
    }
}

/// Compile-time values of one environment; `None` when the build did not set them.
#[derive(Default, Clone, Copy)]
pub(crate) struct EnvValues {
    pub auth_provider: Option<&'static str>,
    pub api_url: Option<&'static str>,
    pub issuer: Option<&'static str>,
    pub client_id: Option<&'static str>,
    pub supabase_url: Option<&'static str>,
    pub supabase_publishable_key: Option<&'static str>,
}

#[derive(Default, Clone, Copy)]
pub(crate) struct Compiled {
    pub environment: Option<&'static str>,
    pub production: EnvValues,
    pub staging: EnvValues,
}

pub(crate) const COMPILED: Compiled = Compiled {
    environment: option_env!("BYCODA_ACCOUNT_ENV"),
    production: EnvValues {
        auth_provider: option_env!("BYCODA_ACCOUNT_AUTH_PROVIDER"),
        api_url: option_env!("BYCODA_ACCOUNT_API_URL"),
        issuer: option_env!("BYCODA_CLERK_ISSUER"),
        client_id: option_env!("BYCODA_CLERK_CLIENT_ID"),
        supabase_url: option_env!("BYCODA_SUPABASE_URL"),
        supabase_publishable_key: option_env!("BYCODA_SUPABASE_PUBLISHABLE_KEY"),
    },
    staging: EnvValues {
        auth_provider: option_env!("BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER"),
        api_url: option_env!("BYCODA_STAGING_ACCOUNT_API_URL"),
        issuer: option_env!("BYCODA_STAGING_CLERK_ISSUER"),
        client_id: option_env!("BYCODA_STAGING_CLERK_CLIENT_ID"),
        supabase_url: option_env!("BYCODA_STAGING_SUPABASE_URL"),
        supabase_publishable_key: option_env!("BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY"),
    },
};

fn pick(
    get: &impl Fn(&str) -> Option<String>,
    name: &str,
    compiled: Option<&'static str>,
) -> Option<String> {
    get(name)
        .or_else(|| compiled.map(str::to_string))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "[::1]")
}

/// HTTPS only, or plain HTTP to a loopback host for local development.
pub(crate) fn valid_origin(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    let host = url.host_str()?;
    let loopback = is_loopback_host(host);
    let allowed = url.scheme() == "https" || (url.scheme() == "http" && loopback);
    (allowed
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| value.trim_end_matches('/').to_string())
}

/// Bare origin for the product-specific Supabase Auth gateway (without `/auth/v1`).
/// Release builds require non-loopback `https://`; debug/test builds also allow
/// `http://127.0.0.1:<port>` for local isolated fixtures. No paths, credentials,
/// wildcards, queries or fragments are accepted.
pub(crate) fn valid_supabase_origin(value: &str, allow_loopback: bool) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    let host = url.host_str()?;
    if host.is_empty() || host.contains('*') {
        return None;
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return None;
    }
    let loopback = is_loopback_host(host);
    let allowed = match url.scheme() {
        "https" => allow_loopback || !loopback,
        "http" => allow_loopback && host == "127.0.0.1" && url.port().is_some(),
        _ => false,
    };
    allowed.then(|| url.origin().ascii_serialization())
}

/// Only public `sb_publishable_*` keys are accepted; legacy JWTs and secret keys are rejected.
pub(crate) fn valid_supabase_publishable_key(value: &str) -> bool {
    let Some(suffix) = value.strip_prefix(SUPABASE_KEY_PREFIX) else {
        return false;
    };
    !suffix.is_empty()
        && value.len() <= SUPABASE_KEY_MAX_LEN
        && suffix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

struct EnvNames {
    auth_provider: &'static str,
    api_url: &'static str,
    clerk_issuer: &'static str,
    clerk_client_id: &'static str,
    supabase_url: &'static str,
    supabase_publishable_key: &'static str,
}

const PROD_NAMES: EnvNames = EnvNames {
    auth_provider: "BYCODA_ACCOUNT_AUTH_PROVIDER",
    api_url: "BYCODA_ACCOUNT_API_URL",
    clerk_issuer: "BYCODA_CLERK_ISSUER",
    clerk_client_id: "BYCODA_CLERK_CLIENT_ID",
    supabase_url: "BYCODA_SUPABASE_URL",
    supabase_publishable_key: "BYCODA_SUPABASE_PUBLISHABLE_KEY",
};

const STAGING_NAMES: EnvNames = EnvNames {
    auth_provider: "BYCODA_STAGING_ACCOUNT_AUTH_PROVIDER",
    api_url: "BYCODA_STAGING_ACCOUNT_API_URL",
    clerk_issuer: "BYCODA_STAGING_CLERK_ISSUER",
    clerk_client_id: "BYCODA_STAGING_CLERK_CLIENT_ID",
    supabase_url: "BYCODA_STAGING_SUPABASE_URL",
    supabase_publishable_key: "BYCODA_STAGING_SUPABASE_PUBLISHABLE_KEY",
};

pub(crate) fn resolve_from(
    get: impl Fn(&str) -> Option<String>,
    compiled: Compiled,
    debug: bool,
) -> Result<Config, AccountError> {
    // Release builds read only the environment selector at runtime.
    let release_get = |name: &str| get(name).filter(|_| debug || name == "BYCODA_ACCOUNT_ENV");
    let get = &release_get;
    let environment = match pick(get, "BYCODA_ACCOUNT_ENV", compiled.environment).as_deref() {
        Some("staging") => Environment::Staging,
        _ => Environment::Production,
    };
    let (values, names) = match environment {
        Environment::Production => (compiled.production, &PROD_NAMES),
        Environment::Staging => (compiled.staging, &STAGING_NAMES),
    };

    let raw_clerk_issuer = pick(get, names.clerk_issuer, values.issuer);
    let raw_clerk_client = pick(get, names.clerk_client_id, values.client_id);
    let raw_supabase_url = pick(get, names.supabase_url, values.supabase_url);
    let raw_supabase_key = pick(
        get,
        names.supabase_publishable_key,
        values.supabase_publishable_key,
    );

    let has_clerk = raw_clerk_issuer.is_some() || raw_clerk_client.is_some();
    let has_supabase = raw_supabase_url.is_some() || raw_supabase_key.is_some();

    let selected = match pick(get, names.auth_provider, values.auth_provider).as_deref() {
        Some("clerk") => {
            if has_supabase {
                return Err(AccountError::not_configured());
            }
            AuthProviderKind::Clerk
        }
        Some("supabase") => {
            if has_clerk {
                return Err(AccountError::not_configured());
            }
            AuthProviderKind::Supabase
        }
        Some(_) => return Err(AccountError::not_configured()),
        None => match (has_clerk, has_supabase) {
            (true, true) => return Err(AccountError::not_configured()),
            (false, true) => AuthProviderKind::Supabase,
            (_, false) => AuthProviderKind::Clerk,
        },
    };

    match selected {
        AuthProviderKind::Clerk => {
            let api_base_url = pick(get, names.api_url, values.api_url)
                .and_then(|v| valid_origin(&v))
                .ok_or_else(AccountError::not_configured)?;
            let issuer = raw_clerk_issuer
                .and_then(|v| valid_origin(&v))
                .ok_or_else(AccountError::not_configured)?;
            let client_id = raw_clerk_client
                .filter(|id| id.len() <= 200 && id.chars().all(|c| c.is_ascii_graphic()))
                .ok_or_else(AccountError::not_configured)?;
            Ok(Config {
                api_base_url,
                issuer: issuer.clone(),
                client_id: Some(client_id.clone()),
                provider: ProviderConfig::Clerk { issuer, client_id },
                environment,
            })
        }
        AuthProviderKind::Supabase => {
            let api_base_url = pick(get, names.api_url, values.api_url)
                .and_then(|v| valid_supabase_origin(&v, debug))
                .ok_or_else(AccountError::not_configured)?;
            let url = raw_supabase_url
                .and_then(|v| valid_supabase_origin(&v, debug))
                .ok_or_else(AccountError::not_configured)?;
            let publishable_key = raw_supabase_key
                .filter(|k| valid_supabase_publishable_key(k))
                .ok_or_else(AccountError::not_configured)?;
            let issuer = format!("{url}/auth/v1");
            Ok(Config {
                api_base_url,
                issuer: issuer.clone(),
                client_id: None,
                provider: ProviderConfig::Supabase {
                    url,
                    issuer,
                    publishable_key,
                },
                environment,
            })
        }
    }
}

pub(crate) fn resolve() -> Result<Config, AccountError> {
    resolve_from(
        |name| std::env::var(name).ok(),
        COMPILED,
        cfg!(debug_assertions),
    )
}

impl Config {
    pub(crate) fn auth_provider(&self) -> AuthProviderKind {
        match &self.provider {
            ProviderConfig::Clerk { .. } => AuthProviderKind::Clerk,
            ProviderConfig::Supabase { .. } => AuthProviderKind::Supabase,
        }
    }

    pub(crate) fn require_client_id(&self) -> Result<&str, AccountError> {
        self.client_id
            .as_deref()
            .ok_or_else(AccountError::not_configured)
    }

    pub(crate) fn supabase(&self) -> Option<(&str, &str, &str)> {
        match &self.provider {
            ProviderConfig::Supabase {
                url,
                issuer,
                publishable_key,
            } => Some((url.as_str(), issuer.as_str(), publishable_key.as_str())),
            ProviderConfig::Clerk { .. } => None,
        }
    }

    /// Keychain account name; providers, environments, APIs and issuers never share a token.
    pub(crate) fn keychain_account(&self) -> String {
        match &self.provider {
            ProviderConfig::Clerk { issuer, .. } => format!("refresh-token:{issuer}"),
            ProviderConfig::Supabase { issuer, .. } => format!(
                "refresh-token:supabase:bycoda:{}:{}:{issuer}",
                self.environment.as_str(),
                self.api_base_url,
            ),
        }
    }

    /// Non-secret storage scope for renderer cache and device id isolation.
    /// `None` for the legacy Clerk default so existing Clerk local storage stays compatible.
    pub(crate) fn renderer_storage_scope(&self) -> Option<String> {
        match &self.provider {
            ProviderConfig::Clerk { .. } => None,
            ProviderConfig::Supabase { issuer, .. } => Some(format!(
                "supabase:bycoda:{}:{}:{issuer}",
                self.environment.as_str(),
                self.api_base_url,
            )),
        }
    }
}
