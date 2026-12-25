use super::*;
use serde_json::json;

/// Offline Slack: each canned response answers the first request whose URL contains its pattern.
#[derive(Default)]
struct Fake {
    responses: Vec<(String, Response)>,
    calls: Vec<(String, Option<String>)>,
    waits: Vec<Duration>,
    timeouts: Vec<Duration>,
    /// Time every request takes.
    latency: Duration,
    elapsed: Duration,
}

impl Fake {
    fn ok(mut self, pattern: &str, body: Value) -> Self {
        self.responses.push((pattern.into(), response(200, body)));
        self
    }

    fn raw(mut self, pattern: &str, response: Response) -> Self {
        self.responses.push((pattern.into(), response));
        self
    }

    fn count(&self, pattern: &str) -> usize {
        self.calls
            .iter()
            .filter(|(url, _)| url.contains(pattern))
            .count()
    }
}

fn response(status: u16, body: Value) -> Response {
    Response {
        status,
        retry_after: None,
        scopes: None,
        body: body.to_string(),
    }
}

fn rate_limited(seconds: f64) -> Response {
    Response {
        status: 429,
        retry_after: Some(seconds),
        scopes: None,
        body: String::new(),
    }
}

impl Http for Fake {
    fn elapsed(&self) -> Duration {
        self.elapsed
    }

    fn send(
        &mut self,
        url: &str,
        json_body: Option<&str>,
        timeout: Duration,
    ) -> Result<Response, String> {
        self.timeouts.push(timeout);
        self.elapsed += self.latency;
        self.calls
            .push((url.to_string(), json_body.map(str::to_string)));
        let index = self
            .responses
            .iter()
            .position(|(pattern, _)| url.contains(pattern.as_str()))
            .ok_or_else(|| format!("unexpected request {url}"))?;
        Ok(self.responses.remove(index).1)
    }

    fn wait(&mut self, delay: Duration) {
        self.waits.push(delay);
    }
}

#[test]
fn config_is_always_empty_object() {
    assert_eq!(normalize_config(&json!(null)).unwrap(), json!({}));
    assert_eq!(normalize_config(&json!({ "x": 1 })).unwrap(), json!({}));
    assert!(normalize_config(&json!("x")).is_err());
    assert!(normalize_config(&json!([1])).is_err());
}

#[test]
fn token_requires_bot_prefix_and_never_echoes_input() {
    let mut secret = Secret::new();
    assert!(bot_token(&secret).is_err());
    secret.insert("botToken".into(), json!("xoxp-user-token-1234"));
    let error = bot_token(&secret).unwrap_err();
    assert!(!error.contains("xoxp-user"));
    secret.insert("botToken".into(), json!("xoxb-1-2\r\nX: y"));
    assert!(bot_token(&secret).is_err());
    secret.insert("botToken".into(), json!("  xoxb-123-456-abc  "));
    assert_eq!(bot_token(&secret).unwrap(), "xoxb-123-456-abc");
}

#[test]
fn conversation_ids_are_validated() {
    assert!(valid_conversation_id("C0123456789").is_ok());
    assert!(valid_conversation_id("D0123ABCDE").is_ok());
    assert!(valid_conversation_id("G01234567").is_ok());
    for bad in [
        "",
        "c0123456789",
        "C01&x=1abc",
        "U0123456789",
        "C0123/../x",
        "C01",
    ] {
        assert!(valid_conversation_id(bad).is_err(), "{bad}");
    }
}

#[test]
fn ts_converts_to_milliseconds() {
    assert_eq!(ts_to_ms("1700000000.123456"), Some(1_700_000_000_123));
    assert_eq!(ts_to_ms("1700000000.5"), Some(1_700_000_000_500));
    assert_eq!(ts_to_ms("1700000000"), Some(1_700_000_000_000));
    assert_eq!(ts_to_ms("abc"), None);
    assert_eq!(ts_to_ms("1.2x"), None);
}

#[test]
fn errors_are_readable_and_name_scopes() {
    let missing = error_text("missing_scope", Some("channels:history"));
    assert!(missing.contains("channels:history"));
    assert!(missing.contains("chat:write"));
    assert!(error_text("invalid_auth", None).contains("rejected the bot token"));
    assert!(error_text("not_in_channel", None).contains("/invite"));
    assert_eq!(
        error_text("weird<script>", None),
        "Slack request failed: weirdscript."
    );

    let limited = Response {
        retry_after: Some(2.2),
        ..response(200, json!({ "ok": false, "error": "ratelimited" }))
    };
    assert_eq!(parse_response(&limited), Err(ApiError::RateLimited(3)));
    assert_eq!(
        parse_response(&rate_limited(0.0)),
        Err(ApiError::RateLimited(1))
    );
    let html = Response {
        status: 503,
        retry_after: None,
        scopes: None,
        body: "<html>".into(),
    };
    assert!(matches!(parse_response(&html), Err(ApiError::Failed(text)) if text.contains("503")));
}

#[test]
fn verify_reports_identity_and_missing_scopes() {
    let mut fake = Fake::default().ok(
        "auth.test",
        json!({ "ok": true, "team": "Acme", "user": "bycoda", "user_id": "U9", "bot_id": "B9" }),
    );
    assert_eq!(verify_with(&mut fake).unwrap(), "Acme (bycoda)");

    let mut partial = Fake::default().raw(
        "auth.test",
        Response {
            scopes: Some("channels:read,chat:write".into()),
            ..response(200, json!({ "ok": true, "team": "Acme", "user": "bycoda" }))
        },
    );
    let error = verify_with(&mut partial).unwrap_err();
    assert!(error.contains("channels:history") && error.contains("users:read"));
    assert!(!error.contains("chat:write,"));
    assert!(missing_scopes(&REQUIRED_SCOPES.join(",")).is_empty());

    let mut revoked = Fake::default().ok(
        "auth.test",
        json!({ "ok": false, "error": "token_revoked" }),
    );
    assert!(verify_with(&mut revoked).unwrap_err().contains("rejected"));
}

#[test]
fn rate_limit_waits_once_when_short_and_fails_when_long() {
    let mut fake = Fake::default()
        .raw("auth.test", rate_limited(2.0))
        .ok("auth.test", json!({ "ok": true, "team": "T", "user": "u" }));
    assert_eq!(verify_with(&mut fake).unwrap(), "T (u)");
    assert_eq!(fake.waits, vec![Duration::from_secs(2)]);

    let mut long = Fake::default().raw("auth.test", rate_limited(30.0));
    assert!(verify_with(&mut long).unwrap_err().contains("30 seconds"));
    assert!(long.waits.is_empty());

    let mut twice = Fake::default()
        .raw("auth.test", rate_limited(1.0))
        .raw("auth.test", rate_limited(1.0));
    assert!(verify_with(&mut twice)
        .unwrap_err()
        .contains("rate limiting"));
    assert_eq!(twice.calls.len(), 2);
}

fn conversations_page() -> Value {
    json!({
        "ok": true,
        "channels": [
            { "id": "C0000000001", "name": "general", "is_channel": true, "updated": 1_000 },
            { "id": "D0000000002", "is_im": true, "user": "U111", "updated": 3_000 },
            { "id": "G0000000003", "name": "mpdm-ana--bora--cem-1", "is_mpim": true, "updated": 2_000 },
            { "id": "bad id", "name": "skip" }
        ],
        "response_metadata": { "next_cursor": "" }
    })
}

#[test]
fn list_threads_titles_previews_and_sorts() {
    let mut fake = Fake::default()
        .ok("users.conversations", conversations_page())
        .ok(
            "channel=D0000000002",
            json!({ "ok": true, "channel": {"latest": { "ts": "1700000000.000100", "user": "U111", "text": "hey <@U111>" }} }),
        )
        .ok("users.info", json!({ "ok": true, "user": { "name": "ana.k", "profile": { "display_name": "Ana" } } }))
        .ok(
            "channel=G0000000003",
            json!({ "ok": true, "channel": {"latest": { "ts": "1700000500.000000", "text": "group" }} }),
        )
        .ok(
            "channel=C0000000001",
            json!({ "ok": true, "channel": {"latest": { "ts": "1600000000.000000", "text": "a &amp; b" }} }),
        );
    let threads = list_threads_with(&mut fake, "acct", 10).unwrap();
    let titles: Vec<&str> = threads.iter().map(|thread| thread.title.as_str()).collect();
    assert_eq!(titles, vec!["ana, bora, cem", "Ana", "#general"]);
    assert_eq!(threads[1].preview, "hey @Ana");
    assert_eq!(threads[1].updated_at, 1_700_000_000_000);
    assert_eq!(threads[2].preview, "a & b");
    assert!(threads
        .iter()
        .all(|thread| thread.provider == Provider::Slack && thread.url.is_none()));
    assert!(fake.calls[0]
        .0
        .contains("types=public_channel%2Cprivate_channel%2Cim%2Cmpim"));
    assert!(fake.calls[0].0.contains("exclude_archived=true"));
}

#[test]
fn previews_resolve_mentioned_users_and_channels() {
    let mut fake = Fake::default()
        .ok(
            "users.conversations",
            json!({ "ok": true, "channels": [{ "id": "C0000000001", "name": "shop" }] }),
        )
        .ok(
            "conversations.info",
            json!({ "ok": true, "channel": {"latest": { "ts": "1.0", "text": "<@U0000009> joined <#C0000000007> :tada:" }}}),
        )
        .ok(
            "users.info?user=U0000009",
            json!({ "ok": true, "user": { "name": "işıl" } }),
        )
        .ok(
            "conversations.info?channel=C0000000007",
            json!({ "ok": true, "channel": { "name": "depo" } }),
        );
    let threads = list_threads_with(&mut fake, "acct", 10).unwrap();
    assert_eq!(threads[0].preview, "@işıl joined #depo 🎉");
}

#[test]
fn slack_refresh_keeps_only_visible_previews_and_limits_requests() {
    let channels: Vec<_> = (0..10)
        .map(|i| json!({"id":format!("C000000000{i}"),"name":format!("room{i}"),"updated":1000}))
        .collect();
    let mut first = Fake::default().ok(
        "users.conversations",
        json!({"ok":true,"channels":channels}),
    );
    for _ in 0..6 {
        first = first.ok(
            "conversations.info",
            json!({"ok":true,"channel":{"latest":{"ts":"1700000000.000100","text":"old"}}}),
        );
    }
    let old = refresh_threads_with(&mut first, "acct", 50, &[], 0).unwrap();
    assert_eq!(first.count("conversations.info"), 6);
    assert_eq!(first.count("conversations.history"), 0);
    assert_eq!(old.len(), 10);
    let mut second = Fake::default().ok("users.conversations", json!({"ok":true,"channels":[
        channels[0], channels[0], {"id":"C0000000009","name":"new","unread_count_display":1,"latest":{"ts":"1700000001.000100","text":"new"}}
    ]})).raw("conversations.info", rate_limited(90.0));
    let updated = refresh_threads_with(&mut second, "acct", 50, &old, 1).unwrap();
    assert_eq!(updated.len(), 2);
    assert_eq!(updated[0].preview, "new");
    assert!(updated[0].unread);
    assert_eq!(updated[1].preview, "old");
}

#[test]
fn list_threads_stops_info_when_rate_limited() {
    let mut fake = Fake::default()
        .ok("users.conversations", conversations_page())
        .ok(
            "channel=D0000000002",
            json!({ "ok": true, "channel": {"latest": null} }),
        )
        .ok(
            "users.info",
            json!({ "ok": true, "user": { "name": "ana" } }),
        )
        .raw("channel=G0000000003", rate_limited(1.0));
    let threads = list_threads_with(&mut fake, "acct", 10).unwrap();
    assert_eq!(threads.len(), 3);
    assert_eq!(fake.count("conversations.info"), 2);
    assert!(fake.waits.is_empty());
    // Without a latest message, the conversation's own activity time is used.
    assert_eq!(
        threads
            .iter()
            .find(|t| t.id == "C0000000001")
            .unwrap()
            .updated_at,
        1_000
    );
}

#[test]
fn partial_workspace_does_not_replace_the_cached_list() {
    let mut fake = Fake::default()
        .ok("users.conversations", json!({"ok":true,"channels":[{"id":"C0000000001","name":"general"}],"response_metadata":{"next_cursor":"next"}}))
        .raw("cursor=next", rate_limited(90.0));
    assert!(conversations(&mut fake).is_err());
}

#[test]
fn list_threads_respects_limit_and_cursor_cap() {
    let mut fake = Fake::default();
    for page in 0..MAX_PAGES + 2 {
        fake = fake.ok(
            "users.conversations",
            json!({
                "ok": true,
                "channels": [{ "id": format!("C00000000{page:02}"), "name": format!("c{page}"), "updated": page }],
                "response_metadata": { "next_cursor": format!("cursor{page}") }
            }),
        );
    }
    for _ in 0..2 {
        fake = fake.ok(
            "conversations.info",
            json!({ "ok": true, "channel": {"latest": null} }),
        );
    }
    let threads = list_threads_with(&mut fake, "acct", 2).unwrap();
    assert_eq!(fake.count("users.conversations"), MAX_PAGES);
    assert!(fake.calls[1].0.contains("cursor=cursor0"));
    assert_eq!(threads.len(), 2);
    assert_eq!(threads[0].title, "#c4");
}

#[test]
fn list_threads_surfaces_info_scope_error() {
    let mut fake = Fake::default()
        .ok(
            "users.conversations",
            json!({ "ok": true, "channels": [{ "id": "C0000000001", "name": "general" }] }),
        )
        .ok(
            "conversations.info",
            json!({ "ok": false, "error": "missing_scope", "needed": "channels:read" }),
        );
    let error = list_threads_with(&mut fake, "acct", 10).unwrap_err();
    assert!(error.contains("channels:read"));
}

#[test]
fn thread_messages_are_oldest_first_with_authors_files_and_outbound() {
    let mut fake = Fake::default()
        .ok("auth.test", json!({ "ok": true, "user_id": "UBOT", "bot_id": "B1" }))
        .ok(
            "conversations.history",
            json!({ "ok": true, "messages": [
                { "ts": "1700000300.000000", "user": "UBOT", "bot_id": "B1", "text": "sent" },
                { "ts": "1700000200.000000", "bot_id": "B2", "username": "CI", "text": "", "attachments": [{ "fallback": "Build passed" }] },
                { "ts": "1700000100.000000", "user": "U111", "text": "hi <@U222>", "reply_count": 2,
                  "files": [{ "name": "a.png", "size": 10 }, { "mode": "hidden_by_limit" }] },
                { "text": "no ts" }
            ]}),
        )
        .ok("user=UBOT", json!({ "ok": true, "user": { "name": "bycoda" } }))
        .ok("user=U111", json!({ "ok": true, "user": { "real_name": "Ana K" } }))
        .ok("user=U222", json!({ "ok": false, "error": "user_not_found" }));
    let page = thread_messages_with(&mut fake, "C0000000001", None).unwrap();
    assert_eq!(page.earlier, None);
    let messages = page.messages;
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[0].author, "Ana K");
    assert_eq!(messages[0].body, "hi @U222\n(2 replies in thread)");
    assert_eq!(
        messages[0].attachments,
        vec![
            Attachment {
                name: "a.png".into(),
                size: Some(10)
            },
            Attachment {
                name: "File".into(),
                size: None
            }
        ]
    );
    assert!(!messages[0].outbound);
    assert_eq!(
        (messages[1].author.as_str(), messages[1].body.as_str()),
        ("CI", "Build passed")
    );
    assert!(!messages[1].outbound);
    assert!(messages[2].outbound);
    assert_eq!(messages[2].author, "bycoda");
    assert_eq!(messages[2].thread_id, "C0000000001");
    assert!(fake.calls[1].0.contains("limit=50"));
}

#[test]
fn history_pages_continue_before_the_oldest_loaded_message() {
    let mut first = Fake::default()
        .ok("auth.test", json!({ "ok": true, "user_id": "UBOT" }))
        .ok(
            "conversations.history",
            json!({ "ok": true, "has_more": true, "messages": [
                { "ts": "3.000100", "text": "c" },
                { "ts": "2.000100", "text": "b" }
            ]}),
        );
    let page = thread_messages_with(&mut first, "C0000000001", None).unwrap();
    assert_eq!(page.earlier.as_deref(), Some("2.000100"));
    assert!(!first.calls[1].0.contains("latest="));

    let mut older = Fake::default()
        .ok("auth.test", json!({ "ok": true, "user_id": "UBOT" }))
        .ok(
            "conversations.history",
            json!({ "ok": true, "has_more": false, "messages": [
                { "ts": "1.000100", "text": "a" }
            ]}),
        );
    let page = thread_messages_with(&mut older, "C0000000001", page.earlier.as_deref()).unwrap();
    assert_eq!(page.earlier, None);
    assert_eq!(page.messages.len(), 1);
    assert!(older.calls[1].0.contains("latest=2.000100"));
}

#[test]
fn history_cursor_must_be_a_message_timestamp() {
    for cursor in ["", "abc", "1700000000", "1.2.3", "1.0&channel=C1", "../x"] {
        assert!(valid_cursor(cursor).is_err(), "{cursor}");
    }
    assert!(valid_cursor("1700000000.000200").is_ok());
}

#[test]
fn user_lookups_stop_after_rate_limit() {
    let mut fake = Fake::default()
        .ok("auth.test", json!({ "ok": true, "user_id": "UBOT" }))
        .ok(
            "conversations.history",
            json!({ "ok": true, "messages": [
                { "ts": "2.0", "user": "U0000002", "text": "b" },
                { "ts": "1.0", "user": "U0000001", "text": "a" }
            ]}),
        )
        .raw("users.info", rate_limited(1.0));
    let messages = thread_messages_with(&mut fake, "C0000000001", None)
        .unwrap()
        .messages;
    assert_eq!(fake.count("users.info"), 1);
    assert_eq!(messages[0].author, "U0000001");
}

fn mentions(count: usize) -> Fake {
    let text: String = (0..count)
        .map(|index| format!("<@U000000{index}> "))
        .collect();
    Fake::default()
        .ok("auth.test", json!({ "ok": true, "user_id": "UBOT" }))
        .ok(
            "conversations.history",
            json!({ "ok": true, "messages": [{ "ts": "1.0", "text": text }] }),
        )
}

#[test]
fn name_lookups_stop_after_their_total_time() {
    let mut fake = mentions(6);
    for _ in 0..6 {
        fake = fake.ok(
            "users.info",
            json!({ "ok": true, "user": { "name": "ana" } }),
        );
    }
    fake.latency = Duration::from_secs(4);
    let messages = thread_messages_with(&mut fake, "C0000000001", None)
        .unwrap()
        .messages;
    assert_eq!(fake.count("users.info"), 3);
    // Two required calls first; each lookup gets only the time that is left.
    let seconds: Vec<u64> = fake.timeouts.iter().map(Duration::as_secs).collect();
    assert_eq!(seconds, vec![20, 20, 10, 6, 2]);
    assert!(messages[0].body.starts_with("@ana @ana @ana @U0000003"));
}

#[test]
fn name_lookups_stop_after_a_transport_error() {
    // The fake has no answer for users.info, which is a transport error.
    let mut fake = mentions(3);
    let messages = thread_messages_with(&mut fake, "C0000000001", None)
        .unwrap()
        .messages;
    assert_eq!(fake.count("users.info"), 1);
    assert!(messages[0].body.starts_with("@U0000000 @U0000001"));
}

#[test]
fn reply_posts_json_and_returns_message() {
    let mut fake = Fake::default()
        .ok(
            "chat.postMessage",
            json!({ "ok": true, "channel": "C0000000001", "ts": "1700000000.000200",
                    "message": { "user": "UBOT", "bot_id": "B1", "text": "hello &amp; bye" } }),
        )
        .ok(
            "users.info",
            json!({ "ok": true, "user": { "name": "bycoda" } }),
        );
    let message = reply_with(&mut fake, "C0000000001", "hello & bye").unwrap();
    assert_eq!(message.id, "1700000000.000200");
    assert_eq!(message.body, "hello & bye");
    assert_eq!(message.author, "bycoda");
    assert!(message.outbound);
    let sent: Value = serde_json::from_str(fake.calls[0].1.as_deref().unwrap()).unwrap();
    assert_eq!(
        sent,
        json!({ "channel": "C0000000001", "text": "hello & bye", "unfurl_links": false, "unfurl_media": false })
    );

    let mut denied = Fake::default().ok(
        "chat.postMessage",
        json!({ "ok": false, "error": "not_in_channel" }),
    );
    assert!(reply_with(&mut denied, "C0000000001", "x")
        .unwrap_err()
        .contains("/invite"));
}

#[test]
fn group_dm_titles() {
    assert_eq!(group_dm_title("mpdm-ana--bora-1"), "ana, bora");
    assert_eq!(group_dm_title("mpdm-a.b--c-d-12"), "a.b, c-d");
    assert_eq!(group_dm_title(""), "Group message");
}

#[test]
fn manifest_lists_every_required_scope() {
    for scope in REQUIRED_SCOPES {
        assert!(
            SLACK_APP_MANIFEST.contains(&format!("- {scope}\n")),
            "{scope}"
        );
    }
    assert!(SLACK_APP_MANIFEST.contains("display_name: bycoda"));
}

fn user_secret(access: &str) -> Secret {
    let mut secret = Secret::new();
    secret.insert("botToken".into(), json!("xoxb-old-bot"));
    secret.insert(
        "slack".into(),
        json!({ "accessToken": access, "refreshToken": "r1", "expiresAt": 0, "clientId": "1.2", "identity": "Acme" }),
    );
    secret
}

#[test]
fn resolver_prefers_signed_in_user_token_over_bot_token() {
    let mut secret = user_secret("xoxp-user-1");
    assert!(uses_user_token(&secret));
    assert_eq!(
        resolve_token(&mut secret).unwrap(),
        Token::User("xoxp-user-1".into())
    );

    let mut bot_only = Secret::new();
    bot_only.insert("botToken".into(), json!(" xoxb-1-2 "));
    assert!(!uses_user_token(&bot_only));
    assert_eq!(
        resolve_token(&mut bot_only).unwrap(),
        Token::Bot("xoxb-1-2".into())
    );

    let mut bad = user_secret("xoxp-bad\ninjected");
    assert!(resolve_token(&mut bad).unwrap_err().contains("Reconnect"));
}

#[test]
fn user_token_marks_own_messages_outbound() {
    let mut fake = Fake::default()
        .ok(
            "auth.test",
            json!({ "ok": true, "team": "Acme", "user": "ana", "user_id": "UANA" }),
        )
        .ok(
            "conversations.history",
            json!({ "ok": true, "messages": [
                { "ts": "2.0", "user": "UANA", "text": "mine" },
                { "ts": "1.0", "user": "UBOB", "text": "theirs" },
                { "ts": "3.0", "bot_id": "B1", "username": "CI", "text": "bot" }
            ]}),
        )
        .ok(
            "user=UANA",
            json!({ "ok": true, "user": { "name": "ana" } }),
        )
        .ok(
            "user=UBOB",
            json!({ "ok": true, "user": { "name": "bob" } }),
        );
    let messages = thread_messages_with(&mut fake, "C0000000001", None)
        .unwrap()
        .messages;
    let outbound: Vec<(&str, bool)> = messages
        .iter()
        .map(|message| (message.body.as_str(), message.outbound))
        .collect();
    assert_eq!(
        outbound,
        vec![("theirs", false), ("mine", true), ("bot", false)]
    );

    let mut reply = Fake::default().ok(
        "chat.postMessage",
        json!({ "ok": true, "ts": "4.0", "message": { "user": "UANA", "text": "hi" } }),
    );
    reply = reply.ok(
        "users.info",
        json!({ "ok": true, "user": { "name": "ana" } }),
    );
    let sent = reply_with(&mut reply, "C0000000001", "hi").unwrap();
    assert!(sent.outbound);
    assert_eq!(sent.author, "ana");
}

#[test]
fn expired_user_token_refreshes_once_and_retries() {
    let mut secret = user_secret("xoxp-old");
    let mut tokens = Vec::new();
    let mut refreshes = 0;
    let result = run_with(
        &mut secret,
        resolve_token,
        |_| {
            refreshes += 1;
            Ok("xoxp-new".into())
        },
        |token| {
            tokens.push(token.to_string());
            let error = if token == "xoxp-old" {
                "token_expired"
            } else {
                ""
            };
            let mut fake = if error.is_empty() {
                Fake::default().ok(
                    "auth.test",
                    json!({ "ok": true, "team": "Acme", "user": "ana" }),
                )
            } else {
                Fake::default().ok("auth.test", json!({ "ok": false, "error": error }))
            };
            verify_with(&mut fake)
        },
    );
    assert_eq!(result.unwrap(), "Acme (ana)");
    assert_eq!(tokens, vec!["xoxp-old", "xoxp-new"]);
    assert_eq!(refreshes, 1);

    // Still rejected after the refresh: one retry only, worded for a person.
    let mut calls = 0;
    let error = run_with(
        &mut user_secret("xoxp-old"),
        resolve_token,
        |_| Ok("xoxp-new".into()),
        |_| {
            calls += 1;
            verify_with(
                &mut Fake::default()
                    .ok("auth.test", json!({ "ok": false, "error": "invalid_auth" })),
            )
        },
    )
    .unwrap_err();
    assert_eq!(calls, 2);
    assert_eq!(error, "Slack sign-in expired. Reconnect this account.");

    // A refresh that needs a new sign-in returns its message.
    let error = run_with::<String>(
        &mut user_secret("xoxp-old"),
        resolve_token,
        |_| Err("Slack sign-in expired. Reconnect this account.".into()),
        |_| Err(error_text("token_expired", None)),
    )
    .unwrap_err();
    assert!(error.contains("Reconnect"));
}

#[test]
fn bot_token_errors_keep_bot_wording_and_never_refresh() {
    let mut secret = Secret::new();
    secret.insert("botToken".into(), json!("xoxb-1"));
    let error = run_with::<String>(
        &mut secret,
        resolve_token,
        |_| panic!("bot tokens are not refreshed"),
        |_| Err(error_text("invalid_auth", None)),
    )
    .unwrap_err();
    assert!(error.contains("rejected the bot token"));
    assert_eq!(
        user_wording(error_text("not_in_channel", None)),
        "You are not a member of this Slack conversation."
    );
    assert!(!error_text("missing_scope", Some("chat:write")).contains("reinstall"));
}

#[test]
fn manifest_declares_user_scopes_and_pkce_redirect() {
    assert!(SLACK_APP_MANIFEST.contains("    user:\n"));
    assert!(SLACK_APP_MANIFEST.contains("    bot:\n"));
    assert!(SLACK_APP_MANIFEST.contains(&format!("- {}\n", oauth::SLACK_REDIRECT_URL)));
    assert!(SLACK_APP_MANIFEST.contains("pkce_enabled: true"));
    let user_scopes: Vec<&str> = oauth::SLACK_USER_SCOPE.split(',').collect();
    assert_eq!(user_scopes, REQUIRED_SCOPES);
}

#[test]
fn read_marker_needs_every_write_scope_the_token_already_has() {
    let mut secret = user_secret("xoxp-1");
    assert!(!can_mark_read(&secret));
    secret.insert(
        GRANTED_SCOPES.into(),
        json!("channels:read,channels:write,im:write"),
    );
    assert!(!can_mark_read(&secret));
    let target = ThreadTarget {
        thread_id: "C0000000001".into(),
        through: 1,
    };
    assert!(mark_read(&mut secret, &[target])
        .unwrap_err()
        .contains("does not allow"));
    secret.insert(
        GRANTED_SCOPES.into(),
        json!("channels:write, groups:write, im:write, mpim:write"),
    );
    assert!(can_mark_read(&secret));
}

#[test]
fn mark_read_never_moves_the_marker_back() {
    let target = ThreadTarget {
        thread_id: "C0000000001".into(),
        through: 5_250,
    };
    let channel = json!({ "latest": { "ts": "9.000100" }, "last_read": "8.000100" });
    let mut fake = Fake::default().ok(
        "channel=C0000000001",
        json!({ "ok": true, "channel": channel }),
    );
    assert_eq!(
        mark_read_with(&mut fake, &[target]).unwrap(),
        ["C0000000001"]
    );
    assert_eq!(fake.calls.len(), 1);
}

#[test]
fn mark_read_never_passes_the_newest_message_the_owner_saw() {
    let target = |id: &str| ThreadTarget {
        thread_id: id.into(),
        through: 5_250,
    };
    let latest = |ts: &str| json!({ "ok": true, "channel": { "latest": { "ts": ts } } });
    let mut fake = Fake::default()
        .ok("channel=C0000000001", latest("5.250001"))
        .ok("conversations.mark", json!({ "ok": true }))
        .ok("channel=C0000000002", latest("9.000100"))
        .ok("conversations.mark", json!({ "ok": true }))
        .raw("channel=C0000000003", rate_limited(60.0));
    let done = mark_read_with(
        &mut fake,
        &[
            target("C0000000001"),
            target("C0000000002"),
            target("C0000000003"),
        ],
    )
    .unwrap();
    assert_eq!(done, ["C0000000001", "C0000000002"]);
    let marked: Vec<Value> = fake
        .calls
        .iter()
        .filter_map(|(_, body)| body.as_deref())
        .map(|body| serde_json::from_str(body).unwrap())
        .collect();
    assert_eq!(marked[0]["ts"], "5.250001");
    // A message that arrived later stays unread.
    assert_eq!(marked[1]["ts"], "5.250999");
}
