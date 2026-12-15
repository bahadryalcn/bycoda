//! Opt-in Bycoda product Supabase Auth (GoTrue `/auth/v1`) client.
//!
//! Uses only the gateway-supported `/auth/v1` endpoints (`authorize` + `token?grant_type=pkce`
//! over the fixed allowlisted loopback redirect, `otp`, `verify`, `token?grant_type=password`,
//! `token?grant_type=refresh_token`, `logout?scope=local`) with the public `sb_publishable_*`
//! `apikey` header, no HTTP redirects, and no wildcard redirects.
use super::error::{AccountError, ErrorKind};
use super::tokens::{TokenError, TokenSet};
use crate::integrations::http::{agent, transport_reason};
use crate::oauth_loopback::sanitize;
use base64::Engine as _;
use serde_json::{json, Value};
use std::time::Duration;

const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

/// Fixed loopback port reserved for opt-in desktop Supabase browser OAuth PKCE callbacks.
/// Must be allowlisted literally (no wildcards) as `http://127.0.0.1:47219/auth/callback`.
pub(crate) const SUPABASE_OAUTH_CALLBACK_PORT: u16 = 47219;
pub(crate) const SUPABASE_OAUTH_CALLBACK_PATH: &str = "/auth/callback";
pub(crate) const SUPABASE_OAUTH_REDIRECT_URI: &str = "http://127.0.0.1:47219/auth/callback";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SupabaseOAuthProvider {
    Google,
    Apple,
    Github,
}

impl SupabaseOAuthProvider {
    pub(crate) fn parse(raw: &str) -> Result<Self, AccountError> {
        match raw {
            "google" => Ok(Self::Google),
            "apple" => Ok(Self::Apple),
            "github" => Ok(Self::Github),
            _ => Err(AccountError::new(
                ErrorKind::Failed,
                "This sign-in provider is not supported.",
            )),
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Apple => "apple",
            Self::Github => "github",
        }
    }
}

/// Validates that the browser OAuth callback matches the exact fixed loopback URI without
/// wildcards, query parameters, fragments, or credentials.
pub(crate) fn validate_supabase_redirect_uri(
    value: &str,
    expected_port: u16,
) -> Result<String, AccountError> {
    let expected = format!("http://127.0.0.1:{expected_port}{SUPABASE_OAUTH_CALLBACK_PATH}");
    let url = url::Url::parse(value).map_err(|_| {
        AccountError::new(
            ErrorKind::Failed,
            "Invalid browser sign-in redirect configuration.",
        )
    })?;
    let ok = value == expected
        && !value.contains('*')
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(expected_port)
        && url.path() == SUPABASE_OAUTH_CALLBACK_PATH
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    if !ok {
        return Err(AccountError::new(
            ErrorKind::Failed,
            "Invalid browser sign-in redirect configuration.",
        ));
    }
    Ok(expected)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SupabaseClient {
    url: String,
    issuer: String,
    publishable_key: String,
}

impl SupabaseClient {
    pub(crate) fn new(
        url: impl Into<String>,
        issuer: impl Into<String>,
        publishable_key: impl Into<String>,
    ) -> Self {
        Self {
            url: url.into(),
            issuer: issuer.into(),
            publishable_key: publishable_key.into(),
        }
    }

    pub(crate) fn authorize_url(
        &self,
        provider: SupabaseOAuthProvider,
        redirect_to: &str,
        expected_port: u16,
        code_challenge: &str,
    ) -> Result<String, AccountError> {
        let redirect = validate_supabase_redirect_uri(redirect_to, expected_port)?;
        let valid_challenge = (43..=128).contains(&code_challenge.len())
            && code_challenge
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
        if !valid_challenge {
            return Err(AccountError::new(
                ErrorKind::Failed,
                "Could not prepare browser sign-in challenge.",
            ));
        }
        let mut url =
            url::Url::parse(&format!("{}/auth/v1/authorize", self.url)).map_err(|_| {
                AccountError::new(
                    ErrorKind::Failed,
                    "Sign-in returned an unexpected configuration.",
                )
            })?;
        if url.origin().ascii_serialization() != self.url || url.path() != "/auth/v1/authorize" {
            return Err(AccountError::new(
                ErrorKind::Failed,
                "Sign-in returned an unexpected configuration.",
            ));
        }
        url.query_pairs_mut()
            .append_pair("provider", provider.as_str())
            .append_pair("redirect_to", &redirect)
            .append_pair("code_challenge", code_challenge)
            .append_pair("code_challenge_method", "s256");
        Ok(url.into())
    }

    pub(crate) fn exchange_pkce_code(
        &self,
        auth_code: &str,
        code_verifier: &str,
    ) -> Result<TokenSet, TokenError> {
        let code = auth_code.trim();
        let verifier = code_verifier.trim();
        if code.is_empty() || verifier.is_empty() {
            return Err(TokenError::InvalidGrant);
        }
        let (status, body) = self.post_json(
            "/auth/v1/token?grant_type=pkce",
            Some(&json!({ "auth_code": code, "code_verifier": verifier })),
            None,
        )?;
        parse_supabase_pkce_response(status, &body, &self.issuer)
    }

    pub(crate) fn request_email_otp(&self, email: &str) -> Result<(), TokenError> {
        let (status, body) = self.post_json(
            "/auth/v1/otp",
            Some(&json!({ "email": email, "create_user": true })),
            None,
        )?;
        parse_otp_start_response(status, &body)
    }

    pub(crate) fn verify_email_otp(&self, email: &str, code: &str) -> Result<TokenSet, TokenError> {
        let (status, body) = self.post_json(
            "/auth/v1/verify",
            Some(&json!({ "type": "email", "email": email, "token": code })),
            None,
        )?;
        parse_supabase_token_response(status, &body, &self.issuer)
    }

    pub(crate) fn sign_in_password(
        &self,
        email: &str,
        password: &str,
    ) -> Result<TokenSet, TokenError> {
        let (status, body) = self.post_json(
            "/auth/v1/token?grant_type=password",
            Some(&json!({ "email": email, "password": password })),
            None,
        )?;
        parse_supabase_token_response(status, &body, &self.issuer)
    }

    pub(crate) fn refresh(&self, refresh_token: &str) -> Result<TokenSet, TokenError> {
        let (status, body) = self.post_json(
            "/auth/v1/token?grant_type=refresh_token",
            Some(&json!({ "refresh_token": refresh_token })),
            None,
        )?;
        parse_supabase_token_response(status, &body, &self.issuer)
    }

    /// Best-effort local logout: revokes only this device's GoTrue session.
    pub(crate) fn logout_local(&self, access_token: &str) {
        if access_token.trim().is_empty() {
            return;
        }
        let _ = self.post_json("/auth/v1/logout?scope=local", None, Some(access_token));
    }

    fn post_json(
        &self,
        path: &str,
        payload: Option<&Value>,
        bearer: Option<&str>,
    ) -> Result<(u16, Value), TokenError> {
        let url = format!("{}{path}", self.url);
        let mut request = agent(HTTP_TIMEOUT, Some(0))
            .post(&url)
            .set("apikey", &self.publishable_key)
            .set("Accept", "application/json");
        if let Some(token) = bearer {
            request = request.set("Authorization", &format!("Bearer {token}"));
        }
        let response = match payload {
            Some(body) => request
                .set("Content-Type", "application/json")
                .send_string(&body.to_string()),
            None => request.call(),
        };
        let response = match response {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(ureq::Error::Transport(error)) => {
                return Err(TokenError::Network(transport_reason(&error)))
            }
        };
        let status = response.status();
        let text = response
            .into_string()
            .map_err(|_| TokenError::Network("the response was interrupted"))?;
        Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
    }
}

pub(crate) fn normalize_email(raw: &str) -> Result<String, AccountError> {
    let email = raw.trim();
    let valid = (3..=254).contains(&email.len())
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && !domain.is_empty()
                && !domain.contains('@')
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
        });
    if !valid {
        return Err(AccountError::new(
            ErrorKind::Failed,
            "Enter a valid email address.",
        ));
    }
    Ok(email.to_string())
}

pub(crate) fn normalize_otp_code(raw: &str) -> Result<String, AccountError> {
    let code = raw.trim();
    if code.is_empty() || code.len() > 32 || !code.chars().all(|c| c.is_ascii_graphic()) {
        return Err(AccountError::new(
            ErrorKind::Failed,
            "Enter the verification code.",
        ));
    }
    Ok(code.to_string())
}

pub(crate) fn validate_password(raw: &str) -> Result<(), AccountError> {
    if raw.is_empty() || raw.len() > 1024 || raw.contains('\0') {
        return Err(AccountError::new(ErrorKind::Failed, "Enter your password."));
    }
    Ok(())
}

fn text(body: &Value, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn error_code(body: &Value) -> Option<String> {
    text(body, "error_code").or_else(|| text(body, "error"))
}

fn classify_error(status: u16, body: &Value, allow_invalid_grant: bool) -> TokenError {
    if status == 429 {
        return TokenError::Failed("Too many sign-in attempts. Try again later.".into());
    }
    if let Some(code) = error_code(body) {
        let lower = code.to_ascii_lowercase();
        let grant_rejected = matches!(
            lower.as_str(),
            "invalid_grant"
                | "invalid_token"
                | "access_denied"
                | "refresh_token_not_found"
                | "refresh_token_already_used"
                | "session_not_found"
                | "session_expired"
                | "user_banned"
                | "user_not_found"
                | "bad_jwt"
        );
        if allow_invalid_grant && grant_rejected && (status == 400 || status == 401) {
            return TokenError::InvalidGrant;
        }
        return match lower.as_str() {
            "invalid_credentials" => TokenError::Failed("Email or password was rejected.".into()),
            "email_not_confirmed" => {
                TokenError::Failed("Confirm your email address before signing in.".into())
            }
            "otp_expired" => {
                TokenError::Failed("That verification code expired or is invalid.".into())
            }
            "otp_disabled" => {
                TokenError::Failed("Email code sign-in is not enabled on this server.".into())
            }
            "over_email_send_rate_limit" | "over_request_rate_limit" => {
                TokenError::Failed("Too many sign-in attempts. Try again later.".into())
            }
            _ => TokenError::Failed(format!("Sign-in failed ({}).", sanitize(&code))),
        };
    }
    TokenError::Failed(format!("Sign-in failed (HTTP {status})."))
}

pub(crate) fn parse_otp_start_response(status: u16, body: &Value) -> Result<(), TokenError> {
    if (200..300).contains(&status) && error_code(body).is_none() {
        return Ok(());
    }
    Err(classify_error(status, body, false))
}

/// Validates that a Supabase GoTrue access token carries the expected product issuer and
/// non-anonymous authenticated claims before the desktop client trusts or stores the session.
/// Cryptographic signature verification remains the responsibility of `bycoda-cloud`.
pub(crate) fn validate_access_token_claims(
    access_token: &str,
    expected_issuer: &str,
) -> Result<(), TokenError> {
    let invalid = || {
        TokenError::Failed("Sign-in returned an unexpected token for this account provider.".into())
    };
    let mut parts = access_token.split('.');
    let (Some(header), Some(payload_b64), Some(sig), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid());
    };
    if header.is_empty() || payload_b64.is_empty() || sig.is_empty() {
        return Err(invalid());
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .map_err(|_| invalid())?;
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if payload.get("iss").and_then(Value::as_str) != Some(expected_issuer) {
        return Err(invalid());
    }
    let aud_ok = match payload.get("aud") {
        Some(Value::String(aud)) => aud == "authenticated",
        Some(Value::Array(items)) => items
            .iter()
            .any(|item| item.as_str() == Some("authenticated")),
        _ => false,
    };
    if !aud_ok {
        return Err(invalid());
    }
    if payload.get("role").and_then(Value::as_str) != Some("authenticated") {
        return Err(invalid());
    }
    if payload.get("is_anonymous").and_then(Value::as_bool) != Some(false) {
        return Err(invalid());
    }
    let valid_uuid = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|raw| uuid::Uuid::parse_str(raw).is_ok())
    };
    if !valid_uuid("sub") || !valid_uuid("session_id") {
        return Err(invalid());
    }
    Ok(())
}

/// Parses a GoTrue PKCE code exchange reply into a `TokenSet`, mapping expired/unknown PKCE
/// flow states to `InvalidGrant` while preserving strict issuer and claim checks.
pub(crate) fn parse_supabase_pkce_response(
    status: u16,
    body: &Value,
    expected_issuer: &str,
) -> Result<TokenSet, TokenError> {
    if let Some(code) = error_code(body) {
        let lower = code.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "flow_state_expired" | "flow_state_not_found"
        ) && (status == 400 || status == 401 || status == 404)
        {
            return Err(TokenError::InvalidGrant);
        }
        if lower == "bad_code_verifier" {
            return Err(TokenError::Failed(
                "Sign-in verification failed. Start again.".into(),
            ));
        }
    }
    parse_supabase_token_response(status, body, expected_issuer)
}

/// Parses a GoTrue token or verify reply into a `TokenSet`, rejecting wrong-product issuers,
/// anonymous tokens, and unproven HTTP errors.
pub(crate) fn parse_supabase_token_response(
    status: u16,
    body: &Value,
    expected_issuer: &str,
) -> Result<TokenSet, TokenError> {
    if error_code(body).is_some() || !(200..300).contains(&status) {
        return Err(classify_error(status, body, true));
    }
    let access_token = text(body, "access_token")
        .ok_or_else(|| TokenError::Failed("Sign-in returned no access token.".into()))?;
    validate_access_token_claims(&access_token, expected_issuer)?;
    let expires_in = body
        .get("expires_in")
        .and_then(Value::as_u64)
        .unwrap_or(3600)
        .clamp(60, 86_400);
    Ok(TokenSet {
        access_token,
        refresh_token: text(body, "refresh_token"),
        expires_in,
    })
}

pub(crate) fn map_sign_in_error(error: TokenError) -> AccountError {
    match error {
        TokenError::Network(reason) => AccountError::offline_because(reason),
        TokenError::InvalidGrant => AccountError::new(
            ErrorKind::Failed,
            "Sign-in was rejected. Check your details and try again.",
        ),
        TokenError::Failed(message) => AccountError::new(ErrorKind::Failed, message),
    }
}
