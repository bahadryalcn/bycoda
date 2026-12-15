//! OAuth endpoints of the account provider: discovery, authorize URL, code exchange,
//! refresh and revocation. Parsing is pure so refresh error mapping is unit tested.
use super::config::{valid_origin, Config, ProviderConfig, SCOPES};
use super::supabase::SupabaseClient;
use crate::integrations::http::{agent, transport_reason};
use serde_json::Value;
use std::time::Duration;

const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Endpoints {
    pub authorization: String,
    pub token: String,
    pub revocation: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct TokenSet {
    pub access_token: String,
    /// Absent when the provider keeps the previous refresh token.
    pub refresh_token: Option<String>,
    pub expires_in: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TokenError {
    /// The grant, code or refresh token is no longer valid.
    InvalidGrant,
    /// No response: offline, DNS, TLS, proxy or timeout. The payload is a fixed phrase.
    Network(&'static str),
    /// The service answered with an error that does not end the session.
    Failed(String),
}

/// Everything the session needs from the provider; replaced by a fake in tests.
pub(crate) trait TokenBackend: Send + Sync {
    fn refresh(&self, refresh_token: &str) -> Result<TokenSet, TokenError>;
    fn revoke(&self, refresh_token: &str, access_token: Option<&str>);
}

impl<T: TokenBackend + ?Sized> TokenBackend for std::sync::Arc<T> {
    fn refresh(&self, refresh_token: &str) -> Result<TokenSet, TokenError> {
        (**self).refresh(refresh_token)
    }
    fn revoke(&self, refresh_token: &str, access_token: Option<&str>) {
        (**self).revoke(refresh_token, access_token)
    }
}

fn endpoint(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?;
    valid_origin(text)?;
    Some(text.to_string())
}

/// Reads the endpoints out of an OpenID discovery document.
pub(crate) fn parse_discovery(body: &Value) -> Option<Endpoints> {
    Some(Endpoints {
        authorization: endpoint(body.get("authorization_endpoint"))?,
        token: endpoint(body.get("token_endpoint"))?,
        revocation: endpoint(body.get("revocation_endpoint")),
    })
}

pub(crate) fn discover(issuer: &str) -> Result<Endpoints, TokenError> {
    let url = format!("{issuer}/.well-known/openid-configuration");
    let response = match agent(HTTP_TIMEOUT, Some(0)).get(&url).call() {
        Ok(response) => response,
        Err(ureq::Error::Status(..)) => {
            return Err(TokenError::Failed(
                "Sign-in is not available right now.".into(),
            ))
        }
        Err(ureq::Error::Transport(error)) => {
            return Err(TokenError::Network(transport_reason(&error)))
        }
    };
    let body: Value = response
        .into_string()
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null);
    parse_discovery(&body)
        .ok_or_else(|| TokenError::Failed("Sign-in returned an unexpected configuration.".into()))
}

pub(crate) fn authorize_url(
    endpoints: &Endpoints,
    client_id: &str,
    redirect: &str,
    state: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(&endpoints.authorization)
        .map_err(|_| "Sign-in returned an unexpected configuration.".to_string())?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect)
        .append_pair("scope", SCOPES)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.into())
}

fn text(body: &Value, key: &str) -> Option<String> {
    body.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Maps a token endpoint reply to tokens or a classified error. `status` is the HTTP
/// status; error codes follow RFC 6749 section 5.2.
pub(crate) fn parse_token_response(status: u16, body: &Value) -> Result<TokenSet, TokenError> {
    if let Some(error) = text(body, "error") {
        // Only a structured OAuth rejection on a 400/401 proves the grant is gone; a
        // gateway or proxy answering with anything else must never end the session.
        let rejected = matches!(
            error.as_str(),
            "invalid_grant" | "invalid_token" | "unauthorized_client" | "access_denied"
        );
        return Err(if rejected && (status == 400 || status == 401) {
            TokenError::InvalidGrant
        } else {
            TokenError::Failed(format!(
                "Sign-in failed ({}).",
                crate::oauth_loopback::sanitize(&error)
            ))
        });
    }
    if !(200..300).contains(&status) {
        return Err(TokenError::Failed(format!(
            "Sign-in failed (HTTP {status})."
        )));
    }
    let access_token = text(body, "access_token")
        .ok_or_else(|| TokenError::Failed("Sign-in returned no access token.".into()))?;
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

fn post_form(url: &str, fields: &[(&str, &str)]) -> Result<(u16, Value), TokenError> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields)
        .finish();
    let response = agent(HTTP_TIMEOUT, Some(0))
        .post(url)
        .set("Content-Type", "application/x-www-form-urlencoded")
        .set("Accept", "application/json")
        .send_string(&body);
    let response = match response {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(ureq::Error::Transport(error)) => {
            return Err(TokenError::Network(transport_reason(&error)))
        }
    };
    let status = response.status();
    // A truncated body is a transport failure, not an empty (and so unproven) reply.
    let text = response
        .into_string()
        .map_err(|_| TokenError::Network("the response was interrupted"))?;
    // A non-JSON body (HTML from a proxy or captive portal) stays `Null`: it carries no proof.
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

pub(crate) fn exchange_code(
    endpoints: &Endpoints,
    client_id: &str,
    code: &str,
    verifier: &str,
    redirect: &str,
) -> Result<TokenSet, TokenError> {
    let (status, body) = post_form(
        &endpoints.token,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
        ],
    )?;
    parse_token_response(status, &body)
}

/// Talks to the configured auth provider (Clerk OIDC by default, or opt-in Supabase GoTrue).
/// Clerk OIDC endpoints are discovered once per backend.
pub(crate) struct HttpBackend {
    config: Config,
    endpoints: std::sync::Mutex<Option<Endpoints>>,
}

impl HttpBackend {
    pub(crate) fn new(config: Config) -> Self {
        Self {
            config,
            endpoints: std::sync::Mutex::new(None),
        }
    }

    pub(crate) fn endpoints(&self) -> Result<Endpoints, TokenError> {
        let ProviderConfig::Clerk { issuer, .. } = &self.config.provider else {
            return Err(TokenError::Failed(
                "This sign-in method is not enabled for this build's account provider.".into(),
            ));
        };
        let mut cached = self
            .endpoints
            .lock()
            .map_err(|_| TokenError::Network("local state is unavailable"))?;
        if let Some(endpoints) = cached.as_ref() {
            return Ok(endpoints.clone());
        }
        let found = discover(issuer)?;
        *cached = Some(found.clone());
        Ok(found)
    }
}

impl TokenBackend for HttpBackend {
    fn refresh(&self, refresh_token: &str) -> Result<TokenSet, TokenError> {
        match &self.config.provider {
            ProviderConfig::Clerk { client_id, .. } => {
                let endpoints = self.endpoints()?;
                let (status, body) = post_form(
                    &endpoints.token,
                    &[
                        ("grant_type", "refresh_token"),
                        ("client_id", client_id.as_str()),
                        ("refresh_token", refresh_token),
                    ],
                )?;
                parse_token_response(status, &body)
            }
            ProviderConfig::Supabase {
                url,
                issuer,
                publishable_key,
            } => SupabaseClient::new(url.clone(), issuer.clone(), publishable_key.clone())
                .refresh(refresh_token),
        }
    }

    /// Best effort: a failed revocation or logout never blocks local sign-out.
    fn revoke(&self, refresh_token: &str, access_token: Option<&str>) {
        match &self.config.provider {
            ProviderConfig::Clerk { client_id, .. } => {
                if refresh_token.is_empty() {
                    return;
                }
                let Ok(endpoints) = self.endpoints() else {
                    return;
                };
                let Some(url) = endpoints.revocation else {
                    return;
                };
                let _ = post_form(
                    &url,
                    &[
                        ("token", refresh_token),
                        ("token_type_hint", "refresh_token"),
                        ("client_id", client_id.as_str()),
                    ],
                ); // -- local sign-out proceeds even when the provider is unreachable.
            }
            ProviderConfig::Supabase {
                url,
                issuer,
                publishable_key,
            } => {
                if let Some(access_token) = access_token {
                    SupabaseClient::new(url.clone(), issuer.clone(), publishable_key.clone())
                        .logout_local(access_token);
                }
            }
        }
    }
}
