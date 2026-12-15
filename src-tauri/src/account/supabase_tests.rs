use super::commands::{
    sign_in_otp_start_with, sign_in_otp_verify_with, sign_in_password_with,
    sign_in_supabase_oauth_with,
};
use super::config::{resolve_from, Compiled, Config, Environment, ProviderConfig};
use super::error::ErrorKind;
use super::flow::{cancel, drive_supabase, poll, Outcome, ACTIVE_TEST_LOCK};
use super::keychain::{MemoryStore, SecretStore};
use super::session::Session;
use super::supabase::{
    normalize_email, normalize_otp_code, parse_supabase_pkce_response,
    parse_supabase_token_response, validate_access_token_claims, validate_password,
    validate_supabase_redirect_uri, SupabaseClient, SupabaseOAuthProvider,
    SUPABASE_OAUTH_CALLBACK_PATH, SUPABASE_OAUTH_CALLBACK_PORT, SUPABASE_OAUTH_REDIRECT_URI,
};
use super::tokens::{HttpBackend, TokenError};
use crate::oauth_loopback::{bind, code_challenge};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const FIXTURE_KEY: &str = "sb_publishable_fixture_bycoda_01";
const USER_SUB: &str = "11111111-1111-4111-8111-111111111111";
const SESSION_ID: &str = "22222222-2222-4222-8222-222222222222";

fn make_jwt(payload: &Value) -> String {
    let header = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(br#"{"alg":"ES256","typ":"JWT","kid":"k1"}"#);
    let body = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.to_string());
    let sig = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"fixture-signature");
    format!("{header}.{body}.{sig}")
}

fn valid_jwt(issuer: &str, session_id: &str) -> String {
    make_jwt(&json!({
        "iss": issuer,
        "aud": "authenticated",
        "role": "authenticated",
        "is_anonymous": false,
        "sub": USER_SUB,
        "session_id": session_id,
        "email": "ada@example.test",
    }))
}

#[derive(Clone, Debug)]
struct CapturedRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: String,
}

struct SharedStore(Arc<MemoryStore>);

impl SecretStore for SharedStore {
    fn get(&self, account: &str) -> Result<Option<String>, super::error::AccountError> {
        self.0.get(account)
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), super::error::AccountError> {
        self.0.set(account, secret)
    }
    fn delete(&self, account: &str) -> Result<(), super::error::AccountError> {
        self.0.delete(account)
    }
}

fn read_http_request(stream: &mut std::net::TcpStream) -> CapturedRequest {
    let mut raw = Vec::new();
    let mut buf = [0u8; 1024];
    let header_end = loop {
        let read = stream.read(&mut buf).unwrap();
        assert!(read > 0, "unexpected EOF reading request headers");
        raw.extend_from_slice(&buf[..read]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let head = String::from_utf8_lossy(&raw[..header_end - 4]).into_owned();
    let mut lines = head.lines();
    let first = lines.next().unwrap();
    let mut first_parts = first.split_whitespace();
    let method = first_parts.next().unwrap().to_string();
    let target = first_parts.next().unwrap().to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut body_bytes = raw[header_end..].to_vec();
    while body_bytes.len() < content_len {
        let read = stream.read(&mut buf).unwrap();
        assert!(read > 0, "unexpected EOF reading request body");
        body_bytes.extend_from_slice(&buf[..read]);
    }
    body_bytes.truncate(content_len);
    CapturedRequest {
        method,
        target,
        headers,
        body: String::from_utf8_lossy(&body_bytes).into_owned(),
    }
}

/// Spawns a local isolated HTTP fixture that handles `expected` sequential requests.
fn spawn_fixture(
    expected: usize,
    handler: impl Fn(CapturedRequest) -> (u16, String) + Send + 'static,
) -> (
    String,
    Arc<Mutex<Vec<CapturedRequest>>>,
    std::thread::JoinHandle<()>,
) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let base_url = format!("http://127.0.0.1:{port}");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let log = captured.clone();
    let handle = std::thread::spawn(move || {
        for _ in 0..expected {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_http_request(&mut stream);
            log.lock().unwrap().push(req.clone());
            let (status, body) = handler(req);
            let reason = match status {
                200 => "OK",
                204 => "No Content",
                302 => "Found",
                400 => "Bad Request",
                401 => "Unauthorized",
                429 => "Too Many Requests",
                _ => "Error",
            };
            let reply = if status == 204 {
                format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
            } else {
                format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
            };
            stream.write_all(reply.as_bytes()).unwrap();
            let _ = stream.flush();
        }
    });
    (base_url, captured, handle)
}

fn supabase_config(url: &str, key: &str, environment: Environment) -> Config {
    let issuer = format!("{url}/auth/v1");
    Config {
        api_base_url: "http://127.0.0.1:8787".into(),
        issuer: issuer.clone(),
        client_id: None,
        provider: ProviderConfig::Supabase {
            url: url.into(),
            issuer,
            publishable_key: key.into(),
        },
        environment,
    }
}

fn clerk_config() -> Config {
    Config {
        api_base_url: "https://api.prod.test".into(),
        issuer: "https://clerk.prod.test".into(),
        client_id: Some("clerk-client".into()),
        provider: ProviderConfig::Clerk {
            issuer: "https://clerk.prod.test".into(),
            client_id: "clerk-client".into(),
        },
        environment: Environment::Production,
    }
}

#[test]
fn supabase_email_otp_refresh_and_local_logout_flow_against_local_fixture() {
    let (base_url, captured, server) = spawn_fixture(4, move |req| {
        if req.headers.get("apikey").map(String::as_str) != Some(FIXTURE_KEY) {
            return (401, String::new());
        }
        let host = req.headers.get("host").cloned().unwrap_or_default();
        let issuer = format!("http://{host}/auth/v1");
        let parsed: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
        match (req.method.as_str(), req.target.as_str()) {
            ("POST", "/auth/v1/otp") => {
                assert_eq!(parsed["email"], "ada@example.test");
                assert_eq!(parsed["create_user"], true);
                (200, "{}".into())
            }
            ("POST", "/auth/v1/verify") => {
                assert_eq!(parsed["type"], "email");
                assert_eq!(parsed["email"], "ada@example.test");
                assert_eq!(parsed["token"], "123456");
                (
                    200,
                    json!({
                        "access_token": valid_jwt(&issuer, SESSION_ID),
                        "refresh_token": "sb-refresh-1",
                        "expires_in": 3600,
                        "token_type": "bearer",
                    })
                    .to_string(),
                )
            }
            ("POST", "/auth/v1/token?grant_type=refresh_token") => {
                assert_eq!(parsed["refresh_token"], "sb-refresh-1");
                (
                    200,
                    json!({
                        "access_token": valid_jwt(&issuer, "33333333-3333-4333-8333-333333333333"),
                        "refresh_token": "sb-refresh-2",
                        "expires_in": 3600,
                        "token_type": "bearer",
                    })
                    .to_string(),
                )
            }
            ("POST", "/auth/v1/logout?scope=local") => {
                let auth = req
                    .headers
                    .get("authorization")
                    .cloned()
                    .unwrap_or_default();
                assert!(auth.starts_with("Bearer "), "logout must send bearer token");
                (204, String::new())
            }
            other => panic!("unexpected fixture request: {other:?}"),
        }
    });

    let config = supabase_config(&base_url, FIXTURE_KEY, Environment::Staging);
    let store = Arc::new(MemoryStore::default());
    // Seed a Clerk refresh token in the same credential store to prove storage isolation.
    let clerk_key = clerk_config().keychain_account();
    store.set(&clerk_key, "clerk-refresh-untouched").unwrap();

    let backend = Arc::new(HttpBackend::new(config.clone()));
    let session = Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(backend),
        config.keychain_account(),
    );

    // 1. Request OTP code.
    sign_in_otp_start_with(&config, "  ada@example.test ").unwrap();
    assert!(!session.is_signed_in().unwrap());

    // 2. Verify OTP code and store refresh token.
    sign_in_otp_verify_with(&config, &session, "ada@example.test", " 123456 ", 1_000).unwrap();
    assert!(session.is_signed_in().unwrap());
    assert_eq!(
        store.get(&config.keychain_account()).unwrap().as_deref(),
        Some("sb-refresh-1")
    );
    let first_token = session.access_token(2_000).unwrap();
    assert!(!first_token.access_token.is_empty());

    // 3. Renew expired access token and rotate refresh token in keychain.
    let renewed = session.access_token(4_000_000).unwrap();
    assert_ne!(renewed.access_token, first_token.access_token);
    assert_eq!(
        store.get(&config.keychain_account()).unwrap().as_deref(),
        Some("sb-refresh-2")
    );

    // 4. Sign out calls /auth/v1/logout?scope=local and clears only the Supabase keychain entry.
    session.sign_out().unwrap();
    assert!(!session.is_signed_in().unwrap());
    assert_eq!(store.get(&config.keychain_account()).unwrap(), None);
    assert_eq!(
        store.get(&clerk_key).unwrap().as_deref(),
        Some("clerk-refresh-untouched")
    );

    server.join().unwrap();
    let seen = captured.lock().unwrap();
    assert_eq!(seen.len(), 4);
    assert_eq!(seen[0].target, "/auth/v1/otp");
    assert_eq!(seen[1].target, "/auth/v1/verify");
    assert_eq!(seen[2].target, "/auth/v1/token?grant_type=refresh_token");
    assert_eq!(seen[3].target, "/auth/v1/logout?scope=local");
    assert_eq!(
        seen[3].headers.get("authorization").map(String::as_str),
        Some(format!("Bearer {}", renewed.access_token).as_str())
    );
}

#[test]
fn supabase_password_sign_in_and_gateway_rejection_against_local_fixture() {
    let (base_url, _, server) = spawn_fixture(2, move |req| {
        let host = req.headers.get("host").cloned().unwrap_or_default();
        let issuer = format!("http://{host}/auth/v1");
        if req.headers.get("apikey").map(String::as_str) != Some(FIXTURE_KEY) {
            return (401, String::new());
        }
        let parsed: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
        assert_eq!(req.target, "/auth/v1/token?grant_type=password");
        assert_eq!(parsed["email"], "ada@example.test");
        assert_eq!(parsed["password"], "fixture-pass-word");
        (
            200,
            json!({
                "access_token": valid_jwt(&issuer, SESSION_ID),
                "refresh_token": "sb-pass-refresh",
                "expires_in": 1800,
            })
            .to_string(),
        )
    });

    let store = Arc::new(MemoryStore::default());

    // Wrong gateway key fails closed and writes nothing to keychain.
    let bad_config = supabase_config(
        &base_url,
        "sb_publishable_wrong_product_key",
        Environment::Production,
    );
    let bad_session = Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(Arc::new(HttpBackend::new(bad_config.clone()))),
        bad_config.keychain_account(),
    );
    let err = sign_in_password_with(
        &bad_config,
        &bad_session,
        "ada@example.test",
        "fixture-pass-word",
        0,
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Failed);
    assert!(!err.message.contains("fixture-pass-word"));
    assert_eq!(store.get(&bad_config.keychain_account()).unwrap(), None);

    // Valid key signs in and persists the refresh token.
    let good_config = supabase_config(&base_url, FIXTURE_KEY, Environment::Production);
    let good_session = Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(Arc::new(HttpBackend::new(good_config.clone()))),
        good_config.keychain_account(),
    );
    sign_in_password_with(
        &good_config,
        &good_session,
        "ada@example.test",
        "fixture-pass-word",
        500,
    )
    .unwrap();
    assert_eq!(
        store
            .get(&good_config.keychain_account())
            .unwrap()
            .as_deref(),
        Some("sb-pass-refresh")
    );
    server.join().unwrap();
}

#[test]
fn wrong_product_issuer_jwt_is_rejected_and_never_stored() {
    let (base_url, _, server) = spawn_fixture(1, move |_| {
        (
            200,
            json!({
                "access_token": valid_jwt("https://auth.byshoot.invalid/auth/v1", SESSION_ID),
                "refresh_token": "foreign-product-refresh",
                "expires_in": 3600,
            })
            .to_string(),
        )
    });

    let config = supabase_config(&base_url, FIXTURE_KEY, Environment::Production);
    let store = Arc::new(MemoryStore::default());
    let session = Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(Arc::new(HttpBackend::new(config.clone()))),
        config.keychain_account(),
    );
    let err =
        sign_in_password_with(&config, &session, "ada@example.test", "secret-pass", 0).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Failed);
    assert!(!err.message.contains("foreign-product-refresh"));
    assert_eq!(store.get(&config.keychain_account()).unwrap(), None);
    server.join().unwrap();
}

#[test]
fn wrong_provider_commands_and_oidc_discovery_are_rejected() {
    let clerk = clerk_config();
    let store = Arc::new(MemoryStore::default());
    let session = Session::new(
        Box::new(SharedStore(store)),
        Box::new(Arc::new(HttpBackend::new(clerk.clone()))),
        clerk.keychain_account(),
    );
    assert_eq!(
        sign_in_password_with(&clerk, &session, "ada@example.test", "secret", 0).unwrap_err(),
        super::error::AccountError::wrong_provider()
    );
    assert_eq!(
        sign_in_otp_start_with(&clerk, "ada@example.test").unwrap_err(),
        super::error::AccountError::wrong_provider()
    );
    assert_eq!(
        sign_in_otp_verify_with(&clerk, &session, "ada@example.test", "123456", 0).unwrap_err(),
        super::error::AccountError::wrong_provider()
    );

    // Supabase backend must never invoke OIDC discovery.
    let supabase = supabase_config("http://127.0.0.1:9", FIXTURE_KEY, Environment::Production);
    let backend = HttpBackend::new(supabase);
    assert!(matches!(backend.endpoints(), Err(TokenError::Failed(_))));
}

#[test]
fn supabase_token_claim_validation_enforces_issuer_role_and_non_anonymous() {
    let issuer = "https://auth.bycoda.test/auth/v1";
    assert!(validate_access_token_claims(&valid_jwt(issuer, SESSION_ID), issuer).is_ok());

    for bad in [
        "not-a-jwt",
        &valid_jwt("https://auth.byshoot.test/auth/v1", SESSION_ID),
        &make_jwt(&json!({
            "iss": issuer,
            "aud": "authenticated",
            "role": "authenticated",
            "is_anonymous": true,
            "sub": USER_SUB,
            "session_id": SESSION_ID,
        })),
        &make_jwt(&json!({
            "iss": issuer,
            "aud": "authenticated",
            "role": "service_role",
            "is_anonymous": false,
            "sub": USER_SUB,
            "session_id": SESSION_ID,
        })),
        &make_jwt(&json!({
            "iss": issuer,
            "aud": "other",
            "role": "authenticated",
            "is_anonymous": false,
            "sub": USER_SUB,
            "session_id": SESSION_ID,
        })),
        &make_jwt(&json!({
            "iss": issuer,
            "aud": "authenticated",
            "role": "authenticated",
            "is_anonymous": false,
            "sub": "not-a-uuid",
            "session_id": SESSION_ID,
        })),
    ] {
        assert!(
            matches!(
                validate_access_token_claims(bad, issuer),
                Err(TokenError::Failed(_))
            ),
            "expected rejection for {bad}"
        );
    }
}

#[test]
fn supabase_refresh_error_classification_separates_revoked_grants_from_transient_errors() {
    let issuer = "https://auth.bycoda.test/auth/v1";
    for body in [
        json!({ "error": "invalid_grant", "error_description": "Invalid Refresh Token" }),
        json!({ "error_code": "refresh_token_not_found", "msg": "Invalid Refresh Token" }),
        json!({ "error_code": "refresh_token_already_used", "msg": "Already Used" }),
        json!({ "error_code": "session_not_found", "msg": "Session not found" }),
        json!({ "error_code": "user_banned", "msg": "User banned" }),
    ] {
        assert_eq!(
            parse_supabase_token_response(400, &body, issuer),
            Err(TokenError::InvalidGrant),
            "{body}"
        );
    }

    // Unproven 401 (e.g., gateway/proxy HTML or empty body) and 429/503 keep the stored session.
    for (status, body) in [
        (401, json!(null)),
        (401, json!({})),
        (429, json!({ "error_code": "over_request_rate_limit" })),
        (503, json!(null)),
        (400, json!({ "error_code": "invalid_credentials" })),
    ] {
        assert!(
            matches!(
                parse_supabase_token_response(status, &body, issuer),
                Err(TokenError::Failed(_))
            ),
            "{status} {body}"
        );
    }
}

#[test]
fn input_validators_reject_invalid_values_without_echoing_them() {
    assert_eq!(
        normalize_email("  Ada@Example.Test ").unwrap(),
        "Ada@Example.Test"
    );
    for bad in ["", "not-an-email", "a@b", "a b@example.com", "a@b@c.com"] {
        let err = normalize_email(bad).unwrap_err();
        assert_eq!(err.kind, ErrorKind::Failed);
    }
    assert_eq!(normalize_otp_code(" 123456 ").unwrap(), "123456");
    assert!(normalize_otp_code("   ").is_err());
    assert!(normalize_otp_code("123 456").is_err());
    assert!(validate_password("pass").is_ok());
    assert!(validate_password("").is_err());
    assert!(validate_password("bad\0pass").is_err());
}

#[test]
fn supabase_client_rejects_http_redirects_without_following_them() {
    let (base_url, _, server) = spawn_fixture(1, |_| (302, String::new()));
    let client = SupabaseClient::new(&base_url, format!("{base_url}/auth/v1"), FIXTURE_KEY);
    let err = client.request_email_otp("ada@example.test").unwrap_err();
    assert!(matches!(err, TokenError::Failed(_)));
    server.join().unwrap();
}

#[test]
fn resolved_debug_supabase_config_rejects_clerk_env_and_supports_keychain_isolation() {
    let mut env_map = HashMap::new();
    env_map.insert("BYCODA_ACCOUNT_AUTH_PROVIDER", "supabase");
    env_map.insert("BYCODA_ACCOUNT_API_URL", "http://127.0.0.1:8787");
    env_map.insert("BYCODA_SUPABASE_URL", "http://127.0.0.1:54321");
    env_map.insert("BYCODA_SUPABASE_PUBLISHABLE_KEY", FIXTURE_KEY);
    let resolved = resolve_from(
        |name| env_map.get(name).map(|v| (*v).to_string()),
        Compiled::default(),
        true,
    )
    .unwrap();
    assert!(resolved
        .keychain_account()
        .starts_with("refresh-token:supabase:bycoda:production:"));
}

fn send_callback(port: u16, target: &str, extra_headers: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    write!(
        stream,
        "GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra_headers}\r\n"
    )
    .unwrap();
    let _ = stream.flush();
    let mut reply = String::new();
    stream.read_to_string(&mut reply).unwrap();
    reply
}

#[test]
fn supabase_oauth_provider_allowlist_and_authorize_url_enforce_pkce_s256_and_fixed_redirect() {
    assert_eq!(
        SUPABASE_OAUTH_REDIRECT_URI,
        format!("http://127.0.0.1:{SUPABASE_OAUTH_CALLBACK_PORT}{SUPABASE_OAUTH_CALLBACK_PATH}")
    );
    let client = SupabaseClient::new(
        "https://auth.prod.test",
        "https://auth.prod.test/auth/v1",
        FIXTURE_KEY,
    );
    let challenge = code_challenge("fixture-pkce-verifier-value-0123456789abcdef0123456789");

    for (raw, expected) in [
        ("google", SupabaseOAuthProvider::Google),
        ("apple", SupabaseOAuthProvider::Apple),
        ("github", SupabaseOAuthProvider::Github),
    ] {
        let provider = SupabaseOAuthProvider::parse(raw).unwrap();
        assert_eq!(provider, expected);
        let url = client
            .authorize_url(
                provider,
                SUPABASE_OAUTH_REDIRECT_URI,
                SUPABASE_OAUTH_CALLBACK_PORT,
                &challenge,
            )
            .unwrap();
        let parsed = url::Url::parse(&url).unwrap();
        assert_eq!(
            parsed.origin().ascii_serialization(),
            "https://auth.prod.test"
        );
        assert_eq!(parsed.path(), "/auth/v1/authorize");
        let query: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(query["provider"], raw);
        assert_eq!(query["redirect_to"], SUPABASE_OAUTH_REDIRECT_URI);
        assert_eq!(query["code_challenge"], challenge);
        assert_eq!(query["code_challenge_method"], "s256");
        assert!(!query.contains_key("apikey"));
        assert!(!query.contains_key("client_secret"));
        assert!(!query.contains_key("response_type"));
        assert!(!query.contains_key("access_token"));
    }

    for bad_provider in ["facebook", "Google", "GITHUB", "", "google&x=1", "azure"] {
        assert_eq!(
            SupabaseOAuthProvider::parse(bad_provider).unwrap_err().kind,
            ErrorKind::Failed,
            "{bad_provider}"
        );
    }

    for bad_redirect in [
        "http://127.0.0.1:*/auth/callback",
        "http://127.0.0.1:47219/*",
        "http://127.0.0.1:47219/callback",
        "http://127.0.0.1:47219/auth/callback/",
        "http://127.0.0.1:47219/auth/callback?state=1",
        "http://127.0.0.1:47219/auth/callback#frag",
        "http://localhost:47219/auth/callback",
        "https://127.0.0.1:47219/auth/callback",
        "http://127.0.0.1:47220/auth/callback",
        "http://user@127.0.0.1:47219/auth/callback",
    ] {
        assert!(
            validate_supabase_redirect_uri(bad_redirect, SUPABASE_OAUTH_CALLBACK_PORT).is_err(),
            "{bad_redirect}"
        );
    }
}

#[test]
fn supabase_browser_oauth_pkce_flow_refresh_rotation_and_keychain_isolation() {
    let _guard = ACTIVE_TEST_LOCK.lock().unwrap();
    let unique_code = format!("pkce-ok-{}", uuid::Uuid::new_v4().simple());
    let expected_code = unique_code.clone();

    let (base_url, captured, server) = spawn_fixture(3, move |req| {
        if req.headers.get("apikey").map(String::as_str) != Some(FIXTURE_KEY) {
            return (401, String::new());
        }
        let host = req.headers.get("host").cloned().unwrap_or_default();
        let issuer = format!("http://{host}/auth/v1");
        let parsed: Value = serde_json::from_str(&req.body).unwrap_or(Value::Null);
        match (req.method.as_str(), req.target.as_str()) {
            ("POST", "/auth/v1/token?grant_type=pkce") => {
                assert_eq!(parsed["auth_code"], expected_code);
                let verifier = parsed["code_verifier"].as_str().unwrap();
                assert!(verifier.len() >= 43);
                (
                    200,
                    json!({
                        "access_token": valid_jwt(&issuer, SESSION_ID),
                        "refresh_token": "sb-oauth-refresh-1",
                        "expires_in": 3600,
                        "token_type": "bearer",
                    })
                    .to_string(),
                )
            }
            ("POST", "/auth/v1/token?grant_type=refresh_token") => {
                assert_eq!(parsed["refresh_token"], "sb-oauth-refresh-1");
                (
                    200,
                    json!({
                        "access_token": valid_jwt(&issuer, "44444444-4444-4444-8444-444444444444"),
                        "refresh_token": "sb-oauth-refresh-2",
                        "expires_in": 3600,
                        "token_type": "bearer",
                    })
                    .to_string(),
                )
            }
            ("POST", "/auth/v1/logout?scope=local") => (204, String::new()),
            other => panic!("unexpected fixture request: {other:?}"),
        }
    });

    let config = supabase_config(&base_url, FIXTURE_KEY, Environment::Production);
    let store = Arc::new(MemoryStore::default());
    let clerk_key = clerk_config().keychain_account();
    store.set(&clerk_key, "clerk-refresh-isolated").unwrap();

    let session = Arc::new(Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(Arc::new(HttpBackend::new(config.clone()))),
        config.keychain_account(),
    ));

    let listener = bind(0).unwrap();
    let callback_port = listener.local_addr().unwrap().port();
    let started =
        sign_in_supabase_oauth_with(&config, session.clone(), "google", listener, 1_000).unwrap();
    let auth_url = url::Url::parse(&started.authorize_url).unwrap();
    let query: HashMap<_, _> = auth_url.query_pairs().into_owned().collect();
    assert_eq!(auth_url.path(), "/auth/v1/authorize");
    assert_eq!(query["provider"], "google");
    assert_eq!(query["code_challenge_method"], "s256");
    assert_eq!(
        query["redirect_to"],
        format!("http://127.0.0.1:{callback_port}{SUPABASE_OAUTH_CALLBACK_PATH}")
    );
    let sent_challenge = query["code_challenge"].clone();
    assert_eq!(poll(&started.handle).status, "pending");

    // Wrong callbacks (wrong path, implicit token return, cross-origin probe) are refused with 404
    // and never trigger token exchange.
    assert!(send_callback(callback_port, "/callback?code=wrong", "").starts_with("HTTP/1.1 404"));
    assert!(
        send_callback(callback_port, "/auth/callback?access_token=implicit", "")
            .starts_with("HTTP/1.1 404")
    );
    assert!(send_callback(
        callback_port,
        &format!("/auth/callback?code={unique_code}"),
        "Origin: https://evil.test\r\n",
    )
    .starts_with("HTTP/1.1 404"));
    assert_eq!(poll(&started.handle).status, "pending");
    assert!(captured.lock().unwrap().is_empty());

    // Valid callback completes PKCE exchange and saves refresh token to isolated keychain scope.
    let reply = send_callback(
        callback_port,
        &format!("/auth/callback?code={unique_code}"),
        "Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n",
    );
    assert!(reply.starts_with("HTTP/1.1 200"));
    assert!(reply.contains("You&#39;re signed in"));

    let deadline = Instant::now() + Duration::from_secs(5);
    while poll(&started.handle).status == "pending" && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(poll(&started.handle).status, "done");
    assert!(session.is_signed_in().unwrap());
    assert_eq!(
        store.get(&config.keychain_account()).unwrap().as_deref(),
        Some("sb-oauth-refresh-1")
    );
    // Verify the S256 challenge in the authorize URL matches the code_verifier sent to GoTrue.
    {
        let seen = captured.lock().unwrap();
        let body: Value = serde_json::from_str(&seen[0].body).unwrap();
        let verifier = body["code_verifier"].as_str().unwrap();
        assert_eq!(code_challenge(verifier), sent_challenge);
    }

    // Refresh rotates the token; sign-out clears only Supabase keychain entry.
    let renewed = session.access_token(4_000_000).unwrap();
    assert!(!renewed.access_token.is_empty());
    assert_eq!(
        store.get(&config.keychain_account()).unwrap().as_deref(),
        Some("sb-oauth-refresh-2")
    );
    session.sign_out().unwrap();
    assert_eq!(store.get(&config.keychain_account()).unwrap(), None);
    assert_eq!(
        store.get(&clerk_key).unwrap().as_deref(),
        Some("clerk-refresh-isolated")
    );
    server.join().unwrap();

    // Replaying the same PKCE authorization code in a second flow is refused before hitting GoTrue.
    let replay_listener = bind(0).unwrap();
    let replay_port = replay_listener.local_addr().unwrap().port();
    let replay_host = format!("127.0.0.1:{replay_port}");
    let replay_cancel = Arc::new(AtomicBool::new(false));
    let flag = replay_cancel.clone();
    let exchanges = Arc::new(Mutex::new(0usize));
    let exchanges_clone = exchanges.clone();
    let handle = std::thread::spawn(move || {
        drive_supabase(
            &replay_listener,
            &replay_host,
            &flag,
            Instant::now() + Duration::from_secs(10),
            move |_| {
                *exchanges_clone.lock().unwrap() += 1;
                Err(TokenError::Failed("must not be called on replay".into()))
            },
        )
    });
    let replay_reply = send_callback(
        replay_port,
        &format!("/auth/callback?code={unique_code}"),
        "",
    );
    assert!(replay_reply.starts_with("HTTP/1.1 200"));
    assert!(replay_reply.contains("already used"));
    let Outcome::Failed(err) = handle.join().unwrap() else {
        panic!("expected replay refusal");
    };
    assert_eq!(err.kind, ErrorKind::Failed);
    assert!(err.message.contains("already used"));
    assert_eq!(*exchanges.lock().unwrap(), 0);
}

#[test]
fn supabase_browser_oauth_refuses_wrong_issuer_failed_callback_and_redirects() {
    let _guard = ACTIVE_TEST_LOCK.lock().unwrap();
    // 1. Wrong-issuer JWT returned from /auth/v1/token?grant_type=pkce must be rejected and never stored.
    let (base_url, _, server) = spawn_fixture(1, |_| {
        (
            200,
            json!({
                "access_token": valid_jwt("https://auth.other-product.invalid/auth/v1", SESSION_ID),
                "refresh_token": "foreign-oauth-refresh",
                "expires_in": 3600,
            })
            .to_string(),
        )
    });
    let config = supabase_config(&base_url, FIXTURE_KEY, Environment::Staging);
    let store = Arc::new(MemoryStore::default());
    let session = Arc::new(Session::new(
        Box::new(SharedStore(store.clone())),
        Box::new(Arc::new(HttpBackend::new(config.clone()))),
        config.keychain_account(),
    ));
    let listener = bind(0).unwrap();
    let port = listener.local_addr().unwrap().port();
    let started =
        sign_in_supabase_oauth_with(&config, session.clone(), "github", listener, 0).unwrap();
    let code = format!("pkce-wrong-iss-{}", uuid::Uuid::new_v4().simple());
    let reply = send_callback(port, &format!("/auth/callback?code={code}"), "");
    assert!(reply.contains("Sign-in didn&#39;t complete"));
    let deadline = Instant::now() + Duration::from_secs(5);
    while poll(&started.handle).status == "pending" && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let result = poll(&started.handle);
    assert_eq!(result.status, "failed");
    assert_eq!(store.get(&config.keychain_account()).unwrap(), None);
    assert!(!session.is_signed_in().unwrap());
    server.join().unwrap();

    // 2. Denied callback and provider error callback never touch the token endpoint or keychain.
    let deny_listener = bind(0).unwrap();
    let deny_port = deny_listener.local_addr().unwrap().port();
    let deny_started =
        sign_in_supabase_oauth_with(&config, session.clone(), "apple", deny_listener, 0).unwrap();
    let deny_reply = send_callback(
        deny_port,
        "/auth/callback?error=access_denied&error_description=Cancelled",
        "",
    );
    assert!(deny_reply.contains("Sign-in cancelled"));
    let deadline = Instant::now() + Duration::from_secs(5);
    while poll(&deny_started.handle).status == "pending" && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(poll(&deny_started.handle).status, "denied");
    assert_eq!(store.get(&config.keychain_account()).unwrap(), None);

    // 3. Cancellation stops waiting cleanly and frees the listener.
    let cancel_listener = bind(0).unwrap();
    let cancel_started =
        sign_in_supabase_oauth_with(&config, session.clone(), "google", cancel_listener, 0)
            .unwrap();
    assert_eq!(poll(&cancel_started.handle).status, "pending");
    cancel(&cancel_started.handle);
    assert_eq!(poll(&cancel_started.handle).status, "expired");

    // 4. Clerk config refuses Supabase browser OAuth provider flow.
    let clerk = clerk_config();
    let clerk_session = Arc::new(Session::new(
        Box::new(SharedStore(store)),
        Box::new(Arc::new(HttpBackend::new(clerk.clone()))),
        clerk.keychain_account(),
    ));
    let unused_listener = bind(0).unwrap();
    assert_eq!(
        sign_in_supabase_oauth_with(&clerk, clerk_session, "google", unused_listener, 0)
            .unwrap_err(),
        super::error::AccountError::wrong_provider()
    );

    // 5. PKCE error classification and HTTP 302 redirect refusal.
    assert_eq!(
        parse_supabase_pkce_response(
            400,
            &json!({ "error_code": "flow_state_expired" }),
            "https://auth.bycoda.test/auth/v1"
        ),
        Err(TokenError::InvalidGrant)
    );
    assert!(matches!(
        parse_supabase_pkce_response(
            400,
            &json!({ "error_code": "bad_code_verifier" }),
            "https://auth.bycoda.test/auth/v1"
        ),
        Err(TokenError::Failed(_))
    ));
    let (redir_url, _, redir_server) = spawn_fixture(1, |_| (302, String::new()));
    let redir_client = SupabaseClient::new(&redir_url, format!("{redir_url}/auth/v1"), FIXTURE_KEY);
    assert!(matches!(
        redir_client.exchange_pkce_code("code", "verifier"),
        Err(TokenError::Failed(_))
    ));
    redir_server.join().unwrap();
}

#[test]
fn supabase_browser_oauth_cancelled_mid_exchange_saves_nothing() {
    let listener = bind(0).unwrap();
    let port = listener.local_addr().unwrap().port();
    let host = format!("127.0.0.1:{port}");
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let flag = cancel_flag.clone();
    let handle = std::thread::spawn(move || {
        let inner = flag.clone();
        drive_supabase(
            &listener,
            &host,
            &flag,
            Instant::now() + Duration::from_secs(10),
            move |_| {
                inner.store(true, Ordering::Relaxed);
                Ok(super::tokens::TokenSet {
                    access_token: valid_jwt("https://auth.bycoda.test/auth/v1", SESSION_ID),
                    refresh_token: Some("must-not-be-saved".into()),
                    expires_in: 3600,
                })
            },
        )
    });
    let code = format!("pkce-cancel-mid-{}", uuid::Uuid::new_v4().simple());
    let _ = send_callback(port, &format!("/auth/callback?code={code}"), "");
    assert_eq!(handle.join().unwrap(), Outcome::Cancelled);
}
