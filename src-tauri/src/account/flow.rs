//! Browser sign-in: PKCE verifier and state, a `127.0.0.1` listener (random port for Clerk,
//! fixed allowlisted loopback port/path for opt-in Supabase PKCE), the code exchange and the
//! hand-off to the session. One flow is active at a time; starting a new one cancels the
//! previous one and frees its port. The UI polls a handle.
use super::error::{AccountError, ErrorKind};
use super::supabase::{
    SupabaseClient, SupabaseOAuthProvider, SUPABASE_OAUTH_CALLBACK_PATH,
    SUPABASE_OAUTH_CALLBACK_PORT, SUPABASE_OAUTH_REDIRECT_URI,
};
use super::tokens::{authorize_url, exchange_code, Endpoints, TokenError, TokenSet};
use crate::oauth_loopback::{
    bind, code_challenge, random_token, sanitize, sanitize_description, wait_for_callback,
    wait_for_checked_callback, Callback, Lang, Waited, CALLBACK_PATH,
};
use crate::oauth_loopback_page::{respond_page, Kind};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// How long the browser has to finish sign-in.
pub(crate) const SIGN_IN_WINDOW: Duration = Duration::from_secs(300);

const REPLAY_GUARD_CAPACITY: usize = 128;
const MAX_CALLBACK_VALUE_LEN: usize = 4096;
const FORBIDDEN_IMPLICIT_PARAMS: &[&str] = &[
    "access_token",
    "refresh_token",
    "id_token",
    "provider_token",
    "provider_refresh_token",
    "token_type",
    "expires_in",
    "expires_at",
];

static CONSUMED_PKCE_CODES: LazyLock<Mutex<VecDeque<[u8; 32]>>> =
    LazyLock::new(|| Mutex::new(VecDeque::with_capacity(REPLAY_GUARD_CAPACITY)));

/// Claims a Supabase PKCE authorization code once; returns `false` on replay so an already
/// observed code is refused locally before reaching the token endpoint.
pub(crate) fn claim_pkce_code(code: &str) -> bool {
    let digest: [u8; 32] = Sha256::digest(code.as_bytes()).into();
    let Ok(mut seen) = CONSUMED_PKCE_CODES.lock() else {
        return false;
    };
    if seen.contains(&digest) {
        return false;
    }
    if seen.len() >= REPLAY_GUARD_CAPACITY {
        seen.pop_front();
    }
    seen.push_back(digest);
    true
}

/// Strictly validates a Supabase PKCE loopback callback request:
/// - `GET /auth/callback?... HTTP/1.1` (or `HTTP/1.0`) with exact path (no traversal/suffix)
/// - Exact single `Host: 127.0.0.1:<port>` header
/// - No `Origin` header, and if `Sec-Fetch-Mode`/`Sec-Fetch-Dest` are present, only top-level document navigation
/// - Refuses `#` fragments, implicit token parameters, duplicate `code`/`error` params, or mixed code+error
pub(crate) fn parse_supabase_callback(line: &str, head: &str, expected_host: &str) -> Callback {
    let mut parts = line.split_ascii_whitespace();
    let (Some("GET"), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Callback::Ignore;
    };
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return Callback::Ignore;
    }
    if target.contains('#') {
        return Callback::Ignore;
    }
    let Some((path, query)) = target.split_once('?') else {
        return Callback::Ignore;
    };
    if path != SUPABASE_OAUTH_CALLBACK_PATH || query.is_empty() {
        return Callback::Ignore;
    }
    if !(head.contains("\r\n\r\n") || head.contains("\n\n")) {
        return Callback::Ignore;
    }

    let mut host_matches = 0usize;
    for header_line in head.lines().skip(1) {
        let trimmed = header_line.trim_end_matches('\r');
        if trimmed.is_empty() {
            break;
        }
        let Some((name, value)) = trimmed.split_once(':') else {
            continue;
        };
        let key = name.trim();
        let val = value.trim();
        if key.eq_ignore_ascii_case("host") {
            if val != expected_host {
                return Callback::Ignore;
            }
            host_matches += 1;
        } else if key.eq_ignore_ascii_case("origin")
            || (key.eq_ignore_ascii_case("sec-fetch-mode") && !val.eq_ignore_ascii_case("navigate"))
            || (key.eq_ignore_ascii_case("sec-fetch-dest") && !val.eq_ignore_ascii_case("document"))
        {
            // Cross-origin or non-navigation requests must never trigger a loopback OAuth callback.
            return Callback::Ignore;
        }
    }
    if host_matches != 1 {
        return Callback::Ignore;
    }

    let mut code: Option<String> = None;
    let mut error: Option<String> = None;
    let mut error_code: Option<String> = None;
    let mut error_description: Option<String> = None;

    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let key = name.as_ref();
        if FORBIDDEN_IMPLICIT_PARAMS
            .iter()
            .any(|forbidden| key.eq_ignore_ascii_case(forbidden))
        {
            return Callback::Ignore;
        }
        match key {
            "code" => {
                if code.is_some()
                    || value.is_empty()
                    || value.len() > MAX_CALLBACK_VALUE_LEN
                    || !value.chars().all(|c| c.is_ascii_graphic())
                {
                    return Callback::Ignore;
                }
                code = Some(value.into_owned());
            }
            "error" => {
                if error.is_some() || value.is_empty() || value.len() > MAX_CALLBACK_VALUE_LEN {
                    return Callback::Ignore;
                }
                error = Some(value.into_owned());
            }
            "error_code" => {
                if error_code.is_some() || value.len() > MAX_CALLBACK_VALUE_LEN {
                    return Callback::Ignore;
                }
                if !value.is_empty() {
                    error_code = Some(value.into_owned());
                }
            }
            "error_description" => {
                if error_description.is_some() || value.len() > MAX_CALLBACK_VALUE_LEN {
                    return Callback::Ignore;
                }
                error_description = Some(value.into_owned());
            }
            _ => {}
        }
    }

    let has_error = error.is_some() || error_code.is_some();
    if code.is_some() && has_error {
        return Callback::Ignore;
    }
    if has_error {
        let denied = error
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("access_denied"))
            || error_code
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case("access_denied"));
        if denied {
            return Callback::Denied;
        }
        let raw_code = error
            .as_deref()
            .or(error_code.as_deref())
            .unwrap_or("error");
        let sanitized_code = sanitize(raw_code);
        let final_code = if sanitized_code.is_empty() {
            "error".to_string()
        } else {
            sanitized_code
        };
        let description = error_description
            .as_deref()
            .map(sanitize_description)
            .unwrap_or_default();
        return Callback::Error(final_code, description);
    }
    match code {
        Some(value) => Callback::Code(value),
        None => Callback::Ignore,
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    Done(TokenSet),
    Denied,
    Cancelled,
    TimedOut,
    Failed(AccountError),
}

fn tab_page(stream: &mut std::net::TcpStream, kind: Kind, reason: &str, lang: Lang) {
    respond_page(stream, kind, reason, lang);
}

/// User-facing error for an OAuth `error` the authorization server sent to the callback.
/// Inputs are already sanitized; the description is appended only for unknown codes.
pub(crate) fn callback_error(code: &str, description: &str) -> AccountError {
    let message = match code {
        "invalid_scope" | "unauthorized_client" | "invalid_client" | "invalid_request" => format!(
            "This build's sign-in configuration was rejected by the account server ({code})."
        ),
        "temporarily_unavailable" | "server_error" => {
            format!("The account server is unavailable right now ({code}). Try again later.")
        }
        _ if description.is_empty() => format!("Sign-in failed ({code})."),
        _ => format!("Sign-in failed ({code}): {description}"),
    };
    AccountError::new(ErrorKind::Failed, message)
}

fn finish_waited(
    waited: Waited,
    cancel: &AtomicBool,
    check_replay: bool,
    exchange: impl FnOnce(&str) -> Result<TokenSet, TokenError>,
) -> Outcome {
    let (callback, mut stream, lang) = match waited {
        Waited::Callback(callback, stream, lang) => (callback, stream, lang),
        Waited::Cancelled => return Outcome::Cancelled,
        Waited::TimedOut => return Outcome::TimedOut,
        Waited::Failed => {
            return Outcome::Failed(AccountError::new(
                ErrorKind::Failed,
                "Could not start browser sign-in.",
            ))
        }
    };
    match callback {
        Callback::Ignore => {
            Outcome::Failed(AccountError::new(ErrorKind::Failed, "Unexpected request."))
        }
        Callback::Denied => {
            tab_page(&mut stream, Kind::Cancelled, "", lang);
            Outcome::Denied
        }
        Callback::Error(code, description) => {
            let error = callback_error(&code, &description);
            tab_page(&mut stream, Kind::Failure, &error.message, lang);
            Outcome::Failed(error)
        }
        Callback::Code(_) if cancel.load(Ordering::Relaxed) => Outcome::Cancelled,
        Callback::Code(code) => {
            if check_replay && !claim_pkce_code(&code) {
                let error = AccountError::new(
                    ErrorKind::Failed,
                    "This sign-in code was already used. Start again.",
                );
                tab_page(&mut stream, Kind::Failure, &error.message, lang);
                return Outcome::Failed(error);
            }
            match exchange(&code) {
                // Cancelled while exchanging: the caller must not save these tokens.
                Ok(_) if cancel.load(Ordering::Relaxed) => Outcome::Cancelled,
                Ok(tokens) => {
                    tab_page(&mut stream, Kind::Success, "", lang);
                    Outcome::Done(tokens)
                }
                Err(error) => {
                    let error = match error {
                        TokenError::Network(reason) => AccountError::offline_because(reason),
                        TokenError::InvalidGrant => AccountError::new(
                            ErrorKind::Failed,
                            "This sign-in request expired. Start again.",
                        ),
                        TokenError::Failed(message) => {
                            AccountError::new(ErrorKind::Failed, message)
                        }
                    };
                    tab_page(&mut stream, Kind::Failure, &error.message, lang);
                    Outcome::Failed(error)
                }
            }
        }
    }
}

/// Waits for the browser callback and exchanges its code. `exchange` gets the code only
/// after the `state` matched; a mismatch is answered with a 404 and ignored.
pub(crate) fn drive(
    listener: &TcpListener,
    state: &str,
    cancel: &AtomicBool,
    deadline: Instant,
    exchange: impl FnOnce(&str) -> Result<TokenSet, TokenError>,
) -> Outcome {
    finish_waited(
        wait_for_callback(listener, state, cancel, deadline),
        cancel,
        false,
        exchange,
    )
}

/// Waits for a strictly validated Supabase PKCE callback on the fixed path and bound host,
/// refuses replayed authorization codes, and exchanges the code with S256 PKCE verifier.
pub(crate) fn drive_supabase(
    listener: &TcpListener,
    expected_host: &str,
    cancel: &AtomicBool,
    deadline: Instant,
    exchange: impl FnOnce(&str) -> Result<TokenSet, TokenError>,
) -> Outcome {
    finish_waited(
        wait_for_checked_callback(listener, cancel, deadline, |line, head| {
            parse_supabase_callback(line, head, expected_host)
        }),
        cancel,
        true,
        exchange,
    )
}

// ---- Active flow registry ----

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    Waiting,
    Done,
    Denied,
    Expired,
    Cancelled,
    Failed(AccountError),
}

struct Active {
    handle: String,
    phase: Phase,
    cancel: Arc<AtomicBool>,
}

static ACTIVE: LazyLock<Mutex<Option<Active>>> = LazyLock::new(|| Mutex::new(None));

#[cfg(test)]
pub(crate) static ACTIVE_TEST_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn set_phase(handle: &str, phase: Phase) {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(flow) = active.as_mut().filter(|flow| flow.handle == handle) {
            if flow.phase == Phase::Waiting {
                flow.phase = phase;
            }
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SignInStart {
    pub handle: String,
    pub authorize_url: String,
    pub expires_in: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SignInPoll {
    /// pending | done | denied | expired | cancelled | failed
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<AccountError>,
}

fn spawn_flow(
    authorize_url: String,
    run: impl FnOnce(Arc<AtomicBool>, Instant) -> Outcome + Send + 'static,
    save: impl FnOnce(TokenSet) -> Result<(), AccountError> + Send + 'static,
) -> Result<SignInStart, AccountError> {
    let handle = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut active) = ACTIVE.lock() {
        *active = Some(Active {
            handle: handle.clone(),
            phase: Phase::Waiting,
            cancel: cancel.clone(),
        });
    }
    let deadline = Instant::now() + SIGN_IN_WINDOW;
    let thread_handle = handle.clone();
    std::thread::Builder::new()
        .name("account-sign-in".into())
        .spawn(move || {
            let outcome = run(cancel.clone(), deadline);
            let phase = match outcome {
                Outcome::Done(_) if cancel.load(Ordering::Relaxed) => Phase::Cancelled,
                Outcome::Done(tokens) => match save(tokens) {
                    Ok(()) => Phase::Done,
                    Err(error) => Phase::Failed(error),
                },
                Outcome::Denied => Phase::Denied,
                Outcome::Cancelled => Phase::Cancelled,
                Outcome::TimedOut => Phase::Expired,
                Outcome::Failed(error) => Phase::Failed(error),
            };
            set_phase(&thread_handle, phase);
        })
        .map_err(|_| AccountError::new(ErrorKind::Failed, "Could not start browser sign-in."))?;
    Ok(SignInStart {
        handle,
        authorize_url,
        expires_in: SIGN_IN_WINDOW.as_secs(),
    })
}

/// Starts a Clerk OIDC flow. `save` stores the tokens (keychain) once the code is exchanged; it
/// runs on the listener thread so the result is ready when the poll reports `done`.
pub(crate) fn start(
    client_id: String,
    endpoints: Endpoints,
    save: impl FnOnce(TokenSet) -> Result<(), AccountError> + Send + 'static,
) -> Result<SignInStart, AccountError> {
    cancel_active();
    let listener = bind(0).map_err(|message| AccountError::new(ErrorKind::Failed, message))?;
    let port = listener
        .local_addr()
        .map_err(|_| AccountError::new(ErrorKind::Failed, "Could not start browser sign-in."))?
        .port();
    let redirect = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let state = random_token();
    let verifier = random_token();
    let url = authorize_url(
        &endpoints,
        &client_id,
        &redirect,
        &state,
        &code_challenge(&verifier),
    )
    .map_err(|message| AccountError::new(ErrorKind::Failed, message))?;
    spawn_flow(
        url,
        move |cancel, deadline| {
            drive(&listener, &state, &cancel, deadline, |code| {
                exchange_code(&endpoints, &client_id, code, &verifier, &redirect)
            })
        },
        save,
    )
}

/// Starts an opt-in Supabase PKCE browser OAuth flow on the fixed allowlisted loopback callback
/// (`http://127.0.0.1:47219/auth/callback`).
pub(crate) fn start_supabase(
    client: SupabaseClient,
    provider: SupabaseOAuthProvider,
    save: impl FnOnce(TokenSet) -> Result<(), AccountError> + Send + 'static,
) -> Result<SignInStart, AccountError> {
    cancel_active();
    let listener = bind(SUPABASE_OAUTH_CALLBACK_PORT)
        .map_err(|message| AccountError::new(ErrorKind::Failed, message))?;
    start_supabase_with_listener(
        client,
        provider,
        listener,
        SUPABASE_OAUTH_REDIRECT_URI.to_string(),
        save,
    )
}

pub(crate) fn start_supabase_with_listener(
    client: SupabaseClient,
    provider: SupabaseOAuthProvider,
    listener: TcpListener,
    redirect_to: String,
    save: impl FnOnce(TokenSet) -> Result<(), AccountError> + Send + 'static,
) -> Result<SignInStart, AccountError> {
    let port = listener
        .local_addr()
        .map_err(|_| AccountError::new(ErrorKind::Failed, "Could not start browser sign-in."))?
        .port();
    let expected_host = format!("127.0.0.1:{port}");
    let verifier = random_token();
    let url = client.authorize_url(provider, &redirect_to, port, &code_challenge(&verifier))?;
    spawn_flow(
        url,
        move |cancel, deadline| {
            drive_supabase(&listener, &expected_host, &cancel, deadline, |code| {
                client.exchange_pkce_code(code, &verifier)
            })
        },
        save,
    )
}

pub(crate) fn poll(handle: &str) -> SignInPoll {
    let phase = ACTIVE
        .lock()
        .ok()
        .and_then(|active| {
            active
                .as_ref()
                .filter(|flow| flow.handle == handle)
                .map(|flow| flow.phase.clone())
        })
        .unwrap_or(Phase::Expired);
    let (status, error) = match phase {
        Phase::Waiting => ("pending", None),
        Phase::Done => ("done", None),
        Phase::Denied => ("denied", None),
        Phase::Expired => ("expired", None),
        Phase::Cancelled => ("cancelled", None),
        Phase::Failed(error) => ("failed", Some(error)),
    };
    SignInPoll { status, error }
}

/// Stops any running sign-in.
pub(crate) fn cancel_active() {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(flow) = active.take() {
            flow.cancel.store(true, Ordering::Relaxed);
        }
    }
}

/// Stops the flow and releases its port; later polls report `expired`.
pub(crate) fn cancel(handle: &str) {
    if let Ok(mut active) = ACTIVE.lock() {
        if active.as_ref().is_some_and(|flow| flow.handle == handle) {
            if let Some(flow) = active.take() {
                flow.cancel.store(true, Ordering::Relaxed);
            }
        }
    }
}
