//! Tauri commands of the account. The UI never sees a refresh token; it gets a short-lived
//! access token per call and talks to the API itself.
use super::config::{self, AuthProviderKind, Config, Environment};
use super::device::{self, DeviceInfo};
use super::error::{AccountError, ErrorKind};
use super::flow::{self, SignInPoll, SignInStart};
use super::keychain::OsStore;
use super::session::{now_ms, AccessToken, Session};
use super::supabase::{
    map_sign_in_error, normalize_email, normalize_otp_code, validate_password, SupabaseClient,
    SupabaseOAuthProvider,
};
use super::tokens::{HttpBackend, TokenError};
use serde::Serialize;
use std::sync::{Arc, LazyLock};

struct Runtime {
    config: Config,
    backend: Arc<HttpBackend>,
    session: Arc<Session>,
}

/// Built once; a changed environment variable needs an app restart.
static RUNTIME: LazyLock<Result<Runtime, AccountError>> = LazyLock::new(|| {
    let config = config::resolve()?;
    let backend = Arc::new(HttpBackend::new(config.clone()));
    let session = Arc::new(Session::new(
        Box::new(OsStore),
        Box::new(backend.clone()),
        config.keychain_account(),
    ));
    Ok(Runtime {
        config,
        backend,
        session,
    })
});

fn runtime() -> Result<&'static Runtime, AccountError> {
    RUNTIME.as_ref().map_err(Clone::clone)
}

fn require_supabase(config: &Config) -> Result<SupabaseClient, AccountError> {
    let Some((url, issuer, publishable_key)) = config.supabase() else {
        return Err(AccountError::wrong_provider());
    };
    Ok(SupabaseClient::new(url, issuer, publishable_key))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AccountError> + Send + 'static,
) -> Result<T, AccountError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| AccountError::new(ErrorKind::Failed, "Account work was interrupted."))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    /// False when this build has no auth provider configured; the UI hides sign-in.
    configured: bool,
    signed_in: bool,
    /// A rotated session token could not be written to the system credential store; it is
    /// held in memory until the app closes.
    keychain_error: bool,
    api_base_url: Option<String>,
    environment: Option<Environment>,
    auth_provider: Option<AuthProviderKind>,
    storage_scope: Option<String>,
}

#[tauri::command]
pub async fn account_status() -> Result<AccountStatus, AccountError> {
    blocking(|| {
        let Ok(runtime) = runtime() else {
            return Ok(AccountStatus {
                configured: false,
                signed_in: false,
                keychain_error: false,
                api_base_url: None,
                environment: None,
                auth_provider: None,
                storage_scope: None,
            });
        };
        Ok(AccountStatus {
            configured: true,
            signed_in: runtime.session.is_signed_in()?,
            keychain_error: runtime.session.keychain_failed(),
            api_base_url: Some(runtime.config.api_base_url.clone()),
            environment: Some(runtime.config.environment),
            auth_provider: Some(runtime.config.auth_provider()),
            storage_scope: runtime.config.renderer_storage_scope(),
        })
    })
    .await
}

#[tauri::command]
pub async fn account_sign_in_start(provider: Option<String>) -> Result<SignInStart, AccountError> {
    blocking(move || {
        let runtime = runtime()?;
        match (runtime.config.auth_provider(), provider) {
            (AuthProviderKind::Clerk, None) => {
                let client_id = runtime.config.require_client_id()?.to_string();
                let endpoints = runtime.backend.endpoints().map_err(|error| match error {
                    TokenError::Network(reason) => AccountError::offline_because(reason),
                    TokenError::InvalidGrant => AccountError::not_configured(),
                    TokenError::Failed(message) => {
                        AccountError::new(ErrorKind::Unavailable, message)
                    }
                })?;
                let session = runtime.session.clone();
                flow::start(client_id, endpoints, move |tokens| {
                    session.save_sign_in(tokens, now_ms())
                })
            }
            (AuthProviderKind::Supabase, Some(raw_provider)) => {
                let client = require_supabase(&runtime.config)?;
                let oauth_provider = SupabaseOAuthProvider::parse(&raw_provider)?;
                let session = runtime.session.clone();
                flow::start_supabase(client, oauth_provider, move |tokens| {
                    session.save_sign_in(tokens, now_ms())
                })
            }
            (AuthProviderKind::Clerk, Some(_)) | (AuthProviderKind::Supabase, None) => {
                Err(AccountError::wrong_provider())
            }
        }
    })
    .await
}

#[cfg(test)]
pub(crate) fn sign_in_supabase_oauth_with(
    config: &Config,
    session: Arc<Session>,
    provider: &str,
    listener: std::net::TcpListener,
    now: u64,
) -> Result<SignInStart, AccountError> {
    let client = require_supabase(config)?;
    let oauth_provider = SupabaseOAuthProvider::parse(provider)?;
    let port = listener
        .local_addr()
        .map_err(|_| AccountError::new(ErrorKind::Failed, "Could not start browser sign-in."))?
        .port();
    let redirect = format!(
        "http://127.0.0.1:{port}{}",
        super::supabase::SUPABASE_OAUTH_CALLBACK_PATH
    );
    flow::start_supabase_with_listener(client, oauth_provider, listener, redirect, move |tokens| {
        session.save_sign_in(tokens, now)
    })
}

pub(crate) fn sign_in_password_with(
    config: &Config,
    session: &Session,
    email: &str,
    password: &str,
    now: u64,
) -> Result<(), AccountError> {
    let client = require_supabase(config)?;
    let email = normalize_email(email)?;
    validate_password(password)?;
    let tokens = client
        .sign_in_password(&email, password)
        .map_err(map_sign_in_error)?;
    session.save_sign_in(tokens, now)
}

pub(crate) fn sign_in_otp_start_with(config: &Config, email: &str) -> Result<(), AccountError> {
    let client = require_supabase(config)?;
    let email = normalize_email(email)?;
    client.request_email_otp(&email).map_err(map_sign_in_error)
}

pub(crate) fn sign_in_otp_verify_with(
    config: &Config,
    session: &Session,
    email: &str,
    code: &str,
    now: u64,
) -> Result<(), AccountError> {
    let client = require_supabase(config)?;
    let email = normalize_email(email)?;
    let code = normalize_otp_code(code)?;
    let tokens = client
        .verify_email_otp(&email, &code)
        .map_err(map_sign_in_error)?;
    session.save_sign_in(tokens, now)
}

#[tauri::command]
pub async fn account_sign_in_password(email: String, password: String) -> Result<(), AccountError> {
    blocking(move || {
        let runtime = runtime()?;
        flow::cancel_active();
        sign_in_password_with(
            &runtime.config,
            &runtime.session,
            &email,
            &password,
            now_ms(),
        )
    })
    .await
}

#[tauri::command]
pub async fn account_sign_in_otp_start(email: String) -> Result<(), AccountError> {
    blocking(move || {
        let runtime = runtime()?;
        sign_in_otp_start_with(&runtime.config, &email)
    })
    .await
}

#[tauri::command]
pub async fn account_sign_in_otp_verify(email: String, code: String) -> Result<(), AccountError> {
    blocking(move || {
        let runtime = runtime()?;
        flow::cancel_active();
        sign_in_otp_verify_with(&runtime.config, &runtime.session, &email, &code, now_ms())
    })
    .await
}

#[tauri::command]
pub fn account_sign_in_poll(handle: String) -> SignInPoll {
    flow::poll(&handle)
}

#[tauri::command]
pub fn account_sign_in_cancel(handle: String) {
    flow::cancel(&handle);
}

#[tauri::command]
pub async fn account_access_token() -> Result<AccessToken, AccountError> {
    blocking(|| runtime()?.session.access_token(now_ms())).await
}

#[tauri::command]
pub async fn account_sign_out() -> Result<(), AccountError> {
    blocking(|| {
        flow::cancel_active();
        runtime()?.session.sign_out()
    })
    .await
}

#[tauri::command]
pub fn account_device_info() -> DeviceInfo {
    device::current()
}
