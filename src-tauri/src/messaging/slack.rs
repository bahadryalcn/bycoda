//! Slack provider over the Web API, authenticated either by a browser sign-in user token
//! (`secret.slack`, see `oauth`) or a pasted bot token (`xoxb-`). A thread is one
//! conversation (channel, private channel, DM or group DM); only top-level messages are read.
mod emoji;
mod text;

use super::oauth::{self, Purpose};
use super::types::{
    Account, Attachment, Message, MessagePage, Provider, Secret, Thread, ThreadTarget,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use text::{message_text, preview_text, referenced_ids, Names};

const API: &str = "https://slack.com/api/";
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RETRY_WAIT_SECS: u64 = 5;
const PAGE_SIZE: &str = "200";
const MAX_PAGES: usize = 5;
const HISTORY_LIMIT: &str = "50";
/// Name lookups per command; users and channels beyond the budget fall back to their ID.
const MAX_NAME_LOOKUPS: usize = 80;
/// Total time for them per command. Names are optional, so they must not hold up the messages.
const NAME_LOOKUP_TIME: Duration = Duration::from_secs(10);

/// Scopes the app needs, as bot scopes or as user scopes (`oauth::SLACK_USER_SCOPE`);
/// shown when Slack reports a missing scope.
pub(crate) const REQUIRED_SCOPES: &[&str] = &[
    "channels:read",
    "channels:history",
    "groups:read",
    "groups:history",
    "im:read",
    "im:history",
    "mpim:read",
    "mpim:history",
    "users:read",
    "chat:write",
];

/// App manifest the user pastes into "Create an app > From a manifest".
#[allow(dead_code)] // shortcut: the settings card may show it later.
pub(crate) const SLACK_APP_MANIFEST: &str = r#"display_information:
  name: bycoda
  description: Read and reply to Slack conversations from bycoda.
features:
  bot_user:
    display_name: bycoda
    always_online: false
oauth_config:
  redirect_urls:
    - https://bycoda.codes/oauth/slack/
  pkce_enabled: true
  scopes:
    user:
      - channels:read
      - channels:history
      - groups:read
      - groups:history
      - im:read
      - im:history
      - mpim:read
      - mpim:history
      - users:read
      - chat:write
    bot:
      - channels:read
      - channels:history
      - groups:read
      - groups:history
      - im:read
      - im:history
      - mpim:read
      - mpim:history
      - users:read
      - chat:write
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
"#;

pub(crate) fn normalize_config(config: &Value) -> Result<Value, String> {
    match config {
        Value::Null | Value::Object(_) => Ok(json!({})),
        _ => Err("Slack settings are invalid.".into()),
    }
}

/// Scopes Slack last reported for the stored token; see `can_mark_read`.
const GRANTED_SCOPES: &str = "grantedScopes";

pub(crate) fn verify(_config: &Value, secret: &mut Secret) -> Result<String, String> {
    // A new credential must not keep what the previous one was allowed to do.
    secret.remove(GRANTED_SCOPES);
    if !uses_user_token(secret) {
        let token = bot_token(secret)?;
        secret.insert("botToken".into(), Value::String(token));
    }
    run(secret, verify_with)
}

#[cfg(test)]
pub(crate) fn list_threads(
    account: &Account,
    secret: &mut Secret,
    limit: usize,
) -> Result<Vec<Thread>, String> {
    run(secret, |http| list_threads_with(http, &account.id, limit))
}

pub(crate) fn refresh_threads(
    account: &Account,
    secret: &mut Secret,
    limit: usize,
    previous: &[Thread],
) -> Result<Vec<Thread>, String> {
    run(secret, |http| {
        refresh_threads_with(
            http,
            &account.id,
            limit,
            previous,
            super::types::now_ms() / 60_000,
        )
    })
}

pub(crate) fn thread_messages(
    _account: &Account,
    secret: &mut Secret,
    thread_id: &str,
    before: Option<&str>,
) -> Result<MessagePage, String> {
    valid_conversation_id(thread_id)?;
    if let Some(cursor) = before {
        valid_cursor(cursor)?;
    }
    run(secret, |http| thread_messages_with(http, thread_id, before))
}

/// A Slack message `ts`: seconds, a dot and microseconds.
fn valid_cursor(cursor: &str) -> Result<(), String> {
    let valid = cursor.len() <= 24
        && cursor.split_once('.').is_some_and(|(seconds, micros)| {
            !seconds.is_empty()
                && !micros.is_empty()
                && seconds
                    .bytes()
                    .chain(micros.bytes())
                    .all(|byte| byte.is_ascii_digit())
        });
    if valid {
        Ok(())
    } else {
        Err("This conversation page is invalid. Reload the conversation.".into())
    }
}

pub(crate) fn reply(
    _account: &Account,
    secret: &mut Secret,
    thread_id: &str,
    body: &str,
) -> Result<Message, String> {
    valid_conversation_id(thread_id)?;
    run(secret, |http| reply_with(http, thread_id, body))
}

/// Whether the stored token may already move the read marker in every kind of conversation.
/// bycoda does not request these scopes, so most accounts do not offer the action.
pub(crate) fn can_mark_read(secret: &Secret) -> bool {
    let granted: HashSet<&str> = secret
        .get(GRANTED_SCOPES)
        .and_then(Value::as_str)
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .collect();
    (granted.contains("channels:write") || granted.contains("channels:manage"))
        && ["groups:write", "im:write", "mpim:write"]
            .iter()
            .all(|scope| granted.contains(scope))
}

/// Moves the read marker for an explicit owner action. Returns the conversations it changed.
pub(crate) fn mark_read(
    secret: &mut Secret,
    targets: &[ThreadTarget],
) -> Result<Vec<String>, String> {
    if !can_mark_read(secret) {
        return Err("This Slack account does not allow bycoda to mark messages as read.".into());
    }
    for target in targets {
        valid_conversation_id(&target.thread_id)?;
    }
    run(secret, |http| mark_read_with(http, targets))
}

/// Runs one command over HTTP with the account token.
fn run<T>(
    secret: &mut Secret,
    mut op: impl FnMut(&mut dyn Http) -> Result<T, String>,
) -> Result<T, String> {
    let granted = std::cell::RefCell::new(None);
    let result = run_with(
        secret,
        resolve_token,
        |secret| oauth::refresh_access_token(Purpose::Slack, secret),
        |token| {
            let mut http = UreqHttp::new(token);
            let result = op(&mut http);
            if http.scopes.is_some() {
                *granted.borrow_mut() = http.scopes;
            }
            result
        },
    );
    if let Some(scopes) = granted.into_inner() {
        secret.insert(GRANTED_SCOPES.into(), Value::String(scopes));
    }
    result
}

/// A rejected user token is refreshed once and the command retried; user-token errors
/// are reworded for a person instead of a bot.
pub(super) fn run_with<T>(
    secret: &mut Secret,
    resolve: impl FnOnce(&mut Secret) -> Result<Token, String>,
    refresh: impl FnOnce(&mut Secret) -> Result<String, String>,
    mut op: impl FnMut(&str) -> Result<T, String>,
) -> Result<T, String> {
    let token = match resolve(secret)? {
        Token::Bot(token) => return op(&token),
        Token::User(token) => token,
    };
    let result = match op(&token) {
        Err(error) if error == BOT_REJECTED => op(&refresh(secret)?),
        other => other,
    };
    result.map_err(user_wording)
}

// ---- HTTP layer (injectable for tests) ----

pub(super) struct Response {
    pub status: u16,
    pub retry_after: Option<f64>,
    /// Value of `X-OAuth-Scopes`, when Slack sends it.
    pub scopes: Option<String>,
    pub body: String,
}

pub(super) trait Http {
    /// `json_body` makes the request a JSON POST; otherwise it is a GET.
    fn send(
        &mut self,
        url: &str,
        json_body: Option<&str>,
        timeout: Duration,
    ) -> Result<Response, String>;
    /// Time since the command started.
    fn elapsed(&self) -> Duration;
    fn wait(&mut self, delay: Duration) {
        std::thread::sleep(delay);
    }
}

struct UreqHttp {
    agent: ureq::Agent,
    authorization: String,
    started: Instant,
    /// Scopes from the last response that named them.
    scopes: Option<String>,
}

impl UreqHttp {
    fn new(token: &str) -> Self {
        Self {
            agent: crate::integrations::http::agent(HTTP_TIMEOUT, Some(0)),
            authorization: format!("Bearer {token}"),
            started: Instant::now(),
            scopes: None,
        }
    }
}

impl Http for UreqHttp {
    fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    fn send(
        &mut self,
        url: &str,
        json_body: Option<&str>,
        timeout: Duration,
    ) -> Result<Response, String> {
        let result = match json_body {
            Some(body) => self
                .agent
                .post(url)
                .timeout(timeout)
                .set("Authorization", &self.authorization)
                .set("Content-Type", "application/json; charset=utf-8")
                .send_string(body),
            None => self
                .agent
                .get(url)
                .timeout(timeout)
                .set("Authorization", &self.authorization)
                .call(),
        };
        let response = match result {
            Ok(response) | Err(ureq::Error::Status(_, response)) => response,
            Err(ureq::Error::Transport(error)) => {
                return Err(crate::integrations::http::unreachable_text(
                    "Slack",
                    &error,
                    json_body.is_some(),
                ))
            }
        };
        let status = response.status();
        let retry_after = response
            .header("Retry-After")
            .and_then(|value| value.trim().parse::<f64>().ok());
        let scopes = response.header("X-OAuth-Scopes").map(str::to_string);
        if scopes.is_some() {
            self.scopes.clone_from(&scopes);
        }
        let body = response
            .into_string()
            .map_err(|_| "Slack returned an unreadable response.".to_string())?;
        Ok(Response {
            status,
            retry_after,
            scopes,
            body,
        })
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum ApiError {
    RateLimited(u64),
    /// No usable answer arrived, for example after a timeout.
    Unreachable(String),
    Failed(String),
}

impl ApiError {
    fn text(self) -> String {
        match self {
            ApiError::RateLimited(seconds) => rate_limit_text(seconds),
            ApiError::Unreachable(message) | ApiError::Failed(message) => message,
        }
    }
}

fn rate_limit_text(seconds: u64) -> String {
    format!("Slack is rate limiting requests. Try again in {seconds} seconds.")
}

fn api_url(method: &str, params: &[(&str, &str)]) -> String {
    let mut url = url::Url::parse(API)
        .and_then(|base| base.join(method))
        .expect("static Slack API URL");
    if !params.is_empty() {
        url.query_pairs_mut().extend_pairs(params.iter().copied());
    }
    url.into()
}

/// One Web API call; on a rate limit it waits once when Slack asks for at most 5 s.
fn call(
    http: &mut dyn Http,
    method: &str,
    params: &[(&str, &str)],
    body: Option<&Value>,
    retry: bool,
) -> Result<(Value, Response), ApiError> {
    call_within(http, method, params, body, retry, HTTP_TIMEOUT)
}

fn call_within(
    http: &mut dyn Http,
    method: &str,
    params: &[(&str, &str)],
    body: Option<&Value>,
    retry: bool,
    timeout: Duration,
) -> Result<(Value, Response), ApiError> {
    let url = api_url(method, params);
    let payload = body.map(Value::to_string);
    let mut retried = false;
    loop {
        let mut response = http
            .send(&url, payload.as_deref(), timeout)
            .map_err(ApiError::Unreachable)?;
        match parse_response(&response) {
            Err(ApiError::RateLimited(seconds))
                if retry && !retried && seconds <= MAX_RETRY_WAIT_SECS =>
            {
                retried = true;
                http.wait(Duration::from_secs(seconds));
            }
            Ok(value) => {
                response.body.clear();
                return Ok((value, response));
            }
            Err(error) => return Err(error),
        }
    }
}

fn retry_seconds(retry_after: Option<f64>) -> u64 {
    retry_after
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
        .map(|seconds| seconds.ceil() as u64)
        .unwrap_or(1)
        .max(1)
}

pub(super) fn parse_response(response: &Response) -> Result<Value, ApiError> {
    if response.status == 429 {
        return Err(ApiError::RateLimited(retry_seconds(response.retry_after)));
    }
    let value: Value = match serde_json::from_str(&response.body) {
        Ok(value) => value,
        Err(_) if response.status >= 500 => {
            return Err(ApiError::Failed(format!(
                "Slack is unavailable right now ({}).",
                response.status
            )))
        }
        Err(_) => {
            return Err(ApiError::Failed(
                "Slack returned an unreadable response.".into(),
            ))
        }
    };
    if value.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(value);
    }
    let code = value.get("error").and_then(Value::as_str).unwrap_or("");
    if code == "ratelimited" {
        return Err(ApiError::RateLimited(retry_seconds(response.retry_after)));
    }
    let needed = value.get("needed").and_then(Value::as_str);
    Err(ApiError::Failed(error_text(code, needed)))
}

fn safe_code(text: &str) -> String {
    text.chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | ':' | ',' | '.' | '-'))
        .take(80)
        .collect()
}

pub(super) fn error_text(code: &str, needed: Option<&str>) -> String {
    match code {
        "invalid_auth" | "not_authed" | "account_inactive" | "token_revoked" | "token_expired"
        | "no_permission" => BOT_REJECTED.into(),
        "missing_scope" => {
            let needed = needed.map(safe_code).filter(|scope| !scope.is_empty());
            let required = REQUIRED_SCOPES.join(", ");
            match needed {
                Some(scope) => format!(
                    "The Slack app is missing the {scope} scope. Add it under OAuth & Permissions and reconnect. Required scopes: {required}."
                ),
                None => format!(
                    "The Slack app is missing a scope. Required scopes: {required}."
                ),
            }
        }
        "not_in_channel" | "channel_not_found" => BOT_NOT_MEMBER.into(),
        "is_archived" => "This conversation is archived.".into(),
        "msg_too_long" => "This message is too long for Slack.".into(),
        "restricted_action" | "cant_post" => BOT_CANT_POST.into(),
        "" => "Slack request failed.".into(),
        other => format!("Slack request failed: {}.", safe_code(other)),
    }
}

const BOT_REJECTED: &str =
    "Slack rejected the bot token. Reinstall the app and paste its current xoxb- token.";
const BOT_NOT_MEMBER: &str =
    "The bot is not a member of this conversation. Invite it with /invite @bycoda.";
const BOT_CANT_POST: &str = "Slack does not allow the bot to post in this conversation.";

/// Rewords bot-specific errors for a signed-in person.
pub(super) fn user_wording(error: String) -> String {
    match error.as_str() {
        BOT_REJECTED => "Slack sign-in expired. Reconnect this account.".into(),
        BOT_NOT_MEMBER => "You are not a member of this Slack conversation.".into(),
        BOT_CANT_POST => "Slack does not allow you to post in this conversation.".into(),
        _ => error,
    }
}

// ---- Token and IDs ----

#[derive(Debug, PartialEq)]
pub(super) enum Token {
    Bot(String),
    User(String),
}

/// Browser sign-in stores a token record under `slack`; it wins over a pasted bot token.
pub(super) fn uses_user_token(secret: &Secret) -> bool {
    secret
        .get(Purpose::Slack.secret_key())
        .is_some_and(Value::is_object)
}

/// The user token is refreshed in place when it is about to expire.
pub(super) fn resolve_token(secret: &mut Secret) -> Result<Token, String> {
    if !uses_user_token(secret) {
        return bot_token(secret).map(Token::Bot);
    }
    let token = oauth::access_token(Purpose::Slack, secret)?;
    if token.len() > 512 || !token.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("Slack sign-in returned an invalid token. Reconnect this account.".into());
    }
    Ok(Token::User(token))
}

pub(super) fn bot_token(secret: &Secret) -> Result<String, String> {
    let token = secret
        .get("botToken")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if token.is_empty() {
        return Err("Paste the Slack bot token (xoxb-…).".into());
    }
    let well_formed = token.starts_with("xoxb-")
        && token.len() <= 256
        && token
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-');
    if !well_formed {
        return Err(
            "This is not a Slack bot token. Copy the Bot User OAuth Token that starts with xoxb-."
                .into(),
        );
    }
    Ok(token.to_string())
}

pub(super) fn valid_conversation_id(id: &str) -> Result<(), String> {
    let valid = (9..=24).contains(&id.len())
        && matches!(id.as_bytes()[0], b'C' | b'D' | b'G')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit());
    if valid {
        Ok(())
    } else {
        Err("This Slack conversation ID is invalid.".into())
    }
}

fn valid_user_id(id: &str) -> bool {
    (3..=24).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
}

// ---- Commands over the injectable HTTP layer ----

/// `auth.test` result; a user token has the person's `user_id` and no `bot_id`.
struct Identity {
    team: String,
    user: String,
    user_id: String,
    bot_id: String,
}

fn auth_test(http: &mut dyn Http) -> Result<(Identity, Option<String>), String> {
    let (value, response) = call(http, "auth.test", &[], None, true).map_err(ApiError::text)?;
    let text = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    Ok((
        Identity {
            team: text("team"),
            user: text("user"),
            user_id: text("user_id"),
            bot_id: text("bot_id"),
        },
        response.scopes,
    ))
}

/// Scopes from `X-OAuth-Scopes` that the app still lacks.
pub(super) fn missing_scopes(granted: &str) -> Vec<&'static str> {
    let granted: HashSet<&str> = granted.split(',').map(str::trim).collect();
    REQUIRED_SCOPES
        .iter()
        .copied()
        .filter(|scope| !granted.contains(scope))
        .collect()
}

pub(super) fn verify_with(http: &mut dyn Http) -> Result<String, String> {
    let (identity, scopes) = auth_test(http)?;
    if let Some(granted) = scopes {
        let missing = missing_scopes(&granted);
        if !missing.is_empty() {
            return Err(format!(
                "The Slack app is missing these scopes: {}. Add them under OAuth & Permissions and reconnect.",
                missing.join(", ")
            ));
        }
    }
    let team = if identity.team.is_empty() {
        "Slack"
    } else {
        identity.team.as_str()
    };
    Ok(if identity.user.is_empty() {
        team.to_string()
    } else {
        format!("{team} ({})", identity.user)
    })
}

/// Per-command cache of user and channel names with a budget of lookups and time.
#[derive(Default)]
pub(super) struct Users {
    names: HashMap<String, String>,
    failed: HashSet<String>,
    lookups: usize,
    spent: Duration,
    blocked: bool,
}

impl Users {
    fn known(&self, id: &str) -> Option<String> {
        self.names.get(id).cloned()
    }

    fn resolve(&mut self, http: &mut dyn Http, id: &str) -> Option<String> {
        if let Some(name) = self.names.get(id) {
            return Some(name.clone());
        }
        if self.blocked
            || self.lookups >= MAX_NAME_LOOKUPS
            || self.spent >= NAME_LOOKUP_TIME
            || self.failed.contains(id)
            || !valid_user_id(id)
        {
            return None;
        }
        self.lookups += 1;
        let is_channel = id.starts_with(['C', 'D', 'G']);
        let (method, key) = if is_channel {
            ("conversations.info", "channel")
        } else {
            ("users.info", "user")
        };
        let started = http.elapsed();
        let left = NAME_LOOKUP_TIME - self.spent;
        let result = call_within(http, method, &[(key, id)], None, false, left);
        self.spent += http.elapsed().saturating_sub(started);
        match result {
            Ok((value, _)) => match value.get(key).and_then(|found| {
                if is_channel {
                    non_empty(found.get("name"))
                } else {
                    user_display_name(found)
                }
            }) {
                Some(name) => {
                    self.names.insert(id.to_string(), name.clone());
                    Some(name)
                }
                None => {
                    self.failed.insert(id.to_string());
                    None
                }
            },
            Err(ApiError::RateLimited(_) | ApiError::Unreachable(_)) => {
                self.blocked = true;
                None
            }
            Err(ApiError::Failed(_)) => {
                self.failed.insert(id.to_string());
                None
            }
        }
    }
}

fn non_empty(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

pub(super) fn user_display_name(user: &Value) -> Option<String> {
    let profile = user.get("profile");
    non_empty(profile.and_then(|profile| profile.get("display_name")))
        .or_else(|| non_empty(profile.and_then(|profile| profile.get("real_name"))))
        .or_else(|| non_empty(user.get("real_name")))
        .or_else(|| non_empty(user.get("name")))
}

/// A failed page must not replace the last complete workspace with a partial list.
fn conversations(http: &mut dyn Http) -> Result<Vec<Value>, String> {
    let mut all = Vec::new();
    let mut cursor = String::new();
    let mut seen = HashSet::new();
    for _ in 0..MAX_PAGES {
        let mut params = vec![
            ("types", "public_channel,private_channel,im,mpim"),
            ("exclude_archived", "true"),
            ("limit", PAGE_SIZE),
        ];
        if !cursor.is_empty() {
            params.push(("cursor", cursor.as_str()));
        }
        let value = match call(http, "users.conversations", &params, None, true) {
            Ok((value, _)) => value,
            Err(error) => return Err(error.text()),
        };
        if let Some(channels) = value.get("channels").and_then(Value::as_array) {
            all.extend(channels.iter().cloned());
        }
        let next = value
            .pointer("/response_metadata/next_cursor")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if next.is_empty() || !seen.insert(next.clone()) {
            break;
        }
        cursor = next;
    }
    Ok(all)
}

fn conversation_activity(conversation: &Value) -> u64 {
    let updated = conversation.get("updated").and_then(Value::as_u64);
    let created = conversation
        .get("created")
        .and_then(Value::as_u64)
        .map(|seconds| seconds.saturating_mul(1000));
    updated.or(created).unwrap_or(0)
}

/// `mpdm-ana--bora--cem-1` → `ana, bora, cem`.
pub(super) fn group_dm_title(name: &str) -> String {
    let inner = name.strip_prefix("mpdm-").unwrap_or(name);
    let inner = match inner.rfind('-') {
        Some(index) if inner[index + 1..].bytes().all(|byte| byte.is_ascii_digit()) => {
            &inner[..index]
        }
        _ => inner,
    };
    let names: Vec<&str> = inner.split("--").filter(|part| !part.is_empty()).collect();
    if names.is_empty() {
        "Group message".into()
    } else {
        names.join(", ")
    }
}

#[cfg(test)]
pub(super) fn list_threads_with(
    http: &mut dyn Http,
    account_id: &str,
    limit: usize,
) -> Result<Vec<Thread>, String> {
    refresh_threads_with(http, account_id, limit, &[], 0)
}

fn refresh_threads_with(
    http: &mut dyn Http,
    account_id: &str,
    limit: usize,
    previous: &[Thread],
    minute: u64,
) -> Result<Vec<Thread>, String> {
    let mut conversations = conversations(http)?;
    let mut seen = HashSet::new();
    conversations.retain(|conversation| {
        conversation
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|id| valid_conversation_id(id).is_ok() && seen.insert(id.to_owned()))
    });
    let prior: HashMap<_, _> = previous
        .iter()
        .filter(|thread| thread.account_id == account_id && thread.provider == Provider::Slack)
        .map(|thread| (thread.id.as_str(), thread))
        .collect();
    conversations.sort_by_key(|conversation| {
        let cached = conversation["id"].as_str().and_then(|id| prior.get(id));
        std::cmp::Reverse(
            conversation_activity(conversation).max(cached.map_or(0, |t| t.updated_at)),
        )
    });
    conversations.truncate(limit);

    // Rotate bounded preview reads. Opening a conversation still fetches its own page.
    const BUDGET: usize = 6;
    let count = conversations.len().max(1);
    let start = (minute % count as u64) as usize * BUDGET % count;

    let mut users = Users::default();
    let mut threads = Vec::new();
    let mut newest = Vec::new();
    let mut info_open = true;
    for (index, conversation) in conversations.iter().enumerate() {
        let id = conversation["id"].as_str().unwrap_or_default().to_string();
        let cached = prior.get(id.as_str());
        let mut latest = conversation
            .get("latest")
            .filter(|m| m["ts"].is_string())
            .cloned();
        let mut use_cached = latest.is_none();
        let mut info = None;
        // Leave the history quota for explicit conversation reads.
        if info_open && latest.is_none() && (index + count - start) % count < BUDGET {
            match call(
                http,
                "conversations.info",
                &[("channel", id.as_str())],
                None,
                false,
            ) {
                Ok((value, _)) => {
                    info = value.get("channel").cloned();
                    latest = info
                        .as_ref()
                        .and_then(|channel| channel.get("latest"))
                        .filter(|message| message["ts"].is_string())
                        .cloned();
                    use_cached = info
                        .as_ref()
                        .is_none_or(|channel| channel.get("latest").is_none());
                }
                Err(ApiError::RateLimited(_)) => info_open = false,
                Err(error) => {
                    let reason = error.text();
                    if reason == BOT_REJECTED || reason.starts_with("The Slack app is missing ") {
                        return Err(reason);
                    }
                    if reason == BOT_NOT_MEMBER {
                        continue;
                    }
                    info_open = false;
                }
            }
        }
        let mut title = conversation_title(http, &mut users, conversation);
        if title == "Direct message" {
            if let Some(previous) = cached {
                title.clone_from(&previous.title);
            }
        }
        let fallback = cached.filter(|_| use_cached);
        let updated_at = latest
            .as_ref()
            .and_then(|message| message.get("ts"))
            .and_then(Value::as_str)
            .and_then(ts_to_ms)
            .unwrap_or_else(|| {
                fallback.map_or_else(
                    || conversation_activity(conversation),
                    |thread| thread.updated_at,
                )
            });
        threads.push(Thread {
            id,
            account_id: account_id.to_string(),
            provider: Provider::Slack,
            title,
            participants: Vec::new(),
            preview: fallback
                .map(|thread| thread.preview.clone())
                .unwrap_or_default(),
            updated_at,
            unread: info
                .as_ref()
                .and_then(|channel| {
                    channel
                        .get("unread_count_display")
                        .or_else(|| channel.get("unread_count"))
                })
                .or_else(|| conversation.get("unread_count_display"))
                .or_else(|| conversation.get("unread_count"))
                .and_then(Value::as_u64)
                .map_or_else(
                    || fallback.is_some_and(|thread| thread.unread),
                    |count| count > 0,
                ),
            url: None,
        });
        newest.push(latest);
    }
    // Titles come first in the lookup budget, then the names the previews mention.
    for (thread, message) in threads.iter_mut().zip(&newest) {
        if let Some(message) = message {
            for id in referenced_ids(message) {
                users.resolve(http, &id);
            }
            thread.preview = preview_text(message, &|id| users.known(id));
        }
    }
    threads.sort_by_key(|thread| std::cmp::Reverse(thread.updated_at));
    Ok(threads)
}

fn conversation_title(http: &mut dyn Http, users: &mut Users, conversation: &Value) -> String {
    let flag = |key: &str| conversation.get(key).and_then(Value::as_bool) == Some(true);
    let name = conversation
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("");
    if flag("is_im") {
        return conversation
            .get("user")
            .and_then(Value::as_str)
            .and_then(|user| users.resolve(http, user))
            .unwrap_or_else(|| "Direct message".into());
    }
    if flag("is_mpim") {
        return group_dm_title(name);
    }
    if name.is_empty() {
        "Conversation".into()
    } else {
        format!("#{name}")
    }
}

pub(super) fn thread_messages_with(
    http: &mut dyn Http,
    thread_id: &str,
    before: Option<&str>,
) -> Result<MessagePage, String> {
    let (me, _) = auth_test(http)?;
    let mut params = vec![("channel", thread_id), ("limit", HISTORY_LIMIT)];
    // `latest` is exclusive by default, so the page ends just before the oldest loaded message.
    if let Some(cursor) = before {
        params.push(("latest", cursor));
    }
    let (value, _) =
        call(http, "conversations.history", &params, None, true).map_err(ApiError::text)?;
    let raw = value
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // History is newest first, so the last raw entry (kept even when it maps to nothing) is the
    // cursor for the next older page.
    let earlier = if value.get("has_more").and_then(Value::as_bool) == Some(true) {
        raw.last()
            .and_then(|message| message.get("ts"))
            .and_then(Value::as_str)
            .map(str::to_string)
    } else {
        None
    };
    let mut users = Users::default();
    for message in &raw {
        if let Some(user) = message.get("user").and_then(Value::as_str) {
            users.resolve(http, user);
        }
        for id in referenced_ids(message) {
            users.resolve(http, &id);
        }
    }
    let mut messages: Vec<Message> = raw
        .iter()
        .filter_map(|message| {
            map_message(message, thread_id, &me.user_id, &me.bot_id, &|id| {
                users.known(id)
            })
        })
        .collect();
    messages.sort_by(|left, right| left.at.cmp(&right.at).then_with(|| left.id.cmp(&right.id)));
    Ok(MessagePage { messages, earlier })
}

pub(super) fn reply_with(
    http: &mut dyn Http,
    thread_id: &str,
    body: &str,
) -> Result<Message, String> {
    let payload = json!({
        "channel": thread_id,
        "text": body,
        "unfurl_links": false,
        "unfurl_media": false,
    });
    let (value, _) =
        call(http, "chat.postMessage", &[], Some(&payload), true).map_err(ApiError::text)?;
    let ts = value
        .get("ts")
        .and_then(Value::as_str)
        .ok_or("Slack did not confirm the message.")?
        .to_string();
    let mut posted = value.get("message").cloned().unwrap_or_else(|| json!({}));
    if let Some(object) = posted.as_object_mut() {
        object.insert("ts".into(), Value::String(ts));
        if object
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .is_empty()
        {
            object.insert("text".into(), Value::String(body.to_string()));
        }
    }
    let mut users = Users::default();
    let user = posted
        .get("user")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !user.is_empty() {
        users.resolve(http, &user);
    }
    let bot_id = posted
        .get("bot_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut message = map_message(&posted, thread_id, &user, &bot_id, &|id| users.known(id))
        .ok_or("Slack did not confirm the message.")?;
    message.outbound = true;
    Ok(message)
}

/// Marks each conversation up to the newest message the owner could see. A failure after some
/// conversations changed reports those instead of hiding them.
pub(super) fn mark_read_with(
    http: &mut dyn Http,
    targets: &[ThreadTarget],
) -> Result<Vec<String>, String> {
    let mut done = Vec::new();
    for target in targets {
        match mark_conversation(http, target) {
            Ok(()) => done.push(target.thread_id.clone()),
            Err(error) if done.is_empty() => return Err(error.text()),
            Err(_) => break,
        }
    }
    Ok(done)
}

fn mark_conversation(http: &mut dyn Http, target: &ThreadTarget) -> Result<(), ApiError> {
    let channel = target.thread_id.as_str();
    // The history quota stays free for reading, as in the list.
    let (info, _) = call(
        http,
        "conversations.info",
        &[("channel", channel)],
        None,
        true,
    )?;
    let ts = info
        .pointer("/channel/latest/ts")
        .and_then(Value::as_str)
        .filter(|ts| ts_to_ms(ts).is_some_and(|at| at <= target.through))
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}.{:03}999", target.through / 1000, target.through % 1000));
    // Reading elsewhere may already be past this point; the marker never moves back.
    let last_read = info.pointer("/channel/last_read").and_then(Value::as_str);
    if last_read
        .and_then(ts_micros)
        .zip(ts_micros(&ts))
        .is_some_and(|(read, wanted)| read >= wanted)
    {
        return Ok(());
    }
    call(
        http,
        "conversations.mark",
        &[],
        Some(&json!({ "channel": channel, "ts": ts })),
        true,
    )?;
    Ok(())
}

// ---- Pure mapping ----

/// Slack `ts` → microseconds, precise enough to order two messages.
fn ts_micros(ts: &str) -> Option<u64> {
    let (seconds, fraction) = ts.split_once('.').unwrap_or((ts, ""));
    if !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let micros: u64 = format!("{fraction:0<6}")[..6].parse().ok()?;
    seconds
        .parse::<u64>()
        .ok()?
        .checked_mul(1_000_000)?
        .checked_add(micros)
}

/// Slack `ts` (`seconds.micros`) → milliseconds.
pub(super) fn ts_to_ms(ts: &str) -> Option<u64> {
    let (seconds, fraction) = ts.split_once('.').unwrap_or((ts, ""));
    let seconds: u64 = seconds.parse().ok()?;
    if !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let millis: u64 = format!("{fraction:0<3}")[..3].parse().ok()?;
    Some(seconds.saturating_mul(1000).saturating_add(millis))
}

pub(super) fn map_message(
    raw: &Value,
    thread_id: &str,
    own_user: &str,
    own_bot: &str,
    names: Names,
) -> Option<Message> {
    let ts = raw.get("ts").and_then(Value::as_str)?;
    let at = ts_to_ms(ts)?;
    let user = raw.get("user").and_then(Value::as_str).unwrap_or("");
    let author = if !user.is_empty() {
        names(user)
            .or_else(|| {
                let profile = raw.get("user_profile");
                non_empty(profile.and_then(|profile| profile.get("display_name")))
                    .or_else(|| non_empty(profile.and_then(|profile| profile.get("real_name"))))
            })
            .unwrap_or_else(|| user.to_string())
    } else {
        non_empty(raw.get("username"))
            .or_else(|| non_empty(raw.pointer("/bot_profile/name")))
            .unwrap_or_else(|| "Slack".into())
    };
    // A user token has no bot ID, so only the person's own user ID marks outbound.
    let outbound = (!own_user.is_empty() && user == own_user)
        || (!own_bot.is_empty() && raw.get("bot_id").and_then(Value::as_str) == Some(own_bot));
    let mut body = message_text(raw, names);
    let replies = raw.get("reply_count").and_then(Value::as_u64).unwrap_or(0);
    if replies > 0 {
        let note = if replies == 1 {
            "(1 reply in thread)".to_string()
        } else {
            format!("({replies} replies in thread)")
        };
        body = if body.is_empty() {
            note
        } else {
            format!("{body}\n{note}")
        };
    }
    let attachments = raw
        .get("files")
        .and_then(Value::as_array)
        .map(|files| {
            files
                .iter()
                .map(|file| Attachment {
                    name: non_empty(file.get("name"))
                        .or_else(|| non_empty(file.get("title")))
                        .unwrap_or_else(|| "File".into()),
                    size: file.get("size").and_then(Value::as_u64),
                })
                .collect()
        })
        .unwrap_or_default();
    Some(Message {
        id: ts.to_string(),
        thread_id: thread_id.to_string(),
        author,
        author_address: None,
        body,
        email_content: None,
        reply_to: Vec::new(),
        at,
        outbound,
        attachments,
    })
}

#[cfg(test)]
#[path = "slack_tests.rs"]
mod tests;
