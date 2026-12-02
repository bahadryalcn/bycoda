//! App update checks for the update channel the user chose in Settings.
//!
//! Stable reads only the feed configured in `tauri.conf.json`. Preview also reads the
//! preview feed and offers whichever signed release is newer, so a preview user still
//! receives the next stable release once it overtakes the last preview. Both feeds are
//! fixed here: the renderer picks a channel, never a URL. Signatures are verified by the
//! updater plugin with the configured public key either way.

use std::{
    error::Error as StdError,
    future::Future,
    io::{self, ErrorKind},
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{Manager, ResourceId, Runtime, Webview};
use tauri_plugin_updater::{Error, Update, UpdaterBuilder, UpdaterExt};
use url::Url;

/// Must match `previewFeedUrl` in `scripts/release/release-candidate.mjs` (tested there).
pub const PREVIEW_FEED_URL: &str =
    "https://github.com/bahadryalcn/bycoda/releases/download/updater-feed/preview.json";

/// Same shape as the updater plugin's `check` result, so the renderer can wrap it in the
/// plugin's `Update` class and reuse its download and install commands.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    raw_json: serde_json::Value,
}

/// Upper bound for one feed request. The plugin has no default timeout, so a stalled
/// connection would otherwise leave the check pending forever.
const FEED_TIMEOUT: Duration = Duration::from_secs(15);

async fn check(builder: UpdaterBuilder, feed: &'static str) -> Result<Option<Update>, String> {
    let started = Instant::now();
    let updater = match builder
        .timeout(FEED_TIMEOUT)
        .header("Cache-Control", "no-cache")
        .and_then(|builder| builder.build())
    {
        Ok(updater) => updater,
        Err(error) => {
            note_feed_outcome(feed, "build", started.elapsed(), Some(&error));
            return Err(error.to_string());
        }
    };
    let result = updater.check().await;
    note_feed_outcome(feed, "check", started.elapsed(), result.as_ref().err());
    result.map_err(|error| error.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FeedFailure {
    kind: &'static str,
    cause: Option<&'static str>,
    status: Option<u16>,
    io_kind: Option<ErrorKind>,
    os_code: Option<i32>,
}

fn network_cause(message: &str) -> Option<&'static str> {
    let message = message.to_ascii_lowercase();
    if message.contains("certificate") {
        Some("tls-certificate")
    } else if message.contains("applicationdata") && message.contains("handshake") {
        Some("tls-unexpected-application-data")
    } else if message.contains("handshake") || message.contains("tls alert") {
        Some("tls-handshake")
    } else if message.contains("dns error") || message.contains("failed to lookup address") {
        Some("dns")
    } else if message.contains("proxy connect")
        || message.contains("proxy authentication")
        || message.contains("tunnel error")
    {
        Some("proxy")
    } else {
        None
    }
}

fn feed_failure(error: &Error) -> FeedFailure {
    let (kind, status) = match error {
        Error::Reqwest(http) => (
            if http.is_timeout() {
                "timeout"
            } else if http.is_connect() {
                "connect"
            } else if http.is_redirect() {
                "redirect"
            } else if http.is_decode() {
                "decode"
            } else if http.is_body() {
                "body"
            } else {
                "request"
            },
            http.status().map(|status| status.as_u16()),
        ),
        Error::ReleaseNotFound => ("no-valid-release", None),
        Error::Serialization(_) => ("decode", None),
        Error::Io(_) => ("io", None),
        _ => ("updater", None),
    };
    let mut failure = FeedFailure {
        kind,
        cause: None,
        status,
        io_kind: None,
        os_code: None,
    };
    let mut current: Option<&(dyn StdError + 'static)> = Some(match error {
        Error::Reqwest(error) => error,
        Error::Io(error) => error,
        _ => return failure,
    });
    // Causes may include URLs or infrastructure names. Emit only fixed classes and numbers.
    for _ in 0..8 {
        let Some(error) = current else { break };
        if let Some(io) = error.downcast_ref::<io::Error>() {
            failure.io_kind = Some(io.kind());
            failure.os_code = io.raw_os_error().or(failure.os_code);
        }
        if let Some(cause) = network_cause(&error.to_string()) {
            failure.cause = Some(cause);
        }
        current = error.source();
    }
    failure
}

static STABLE_FAILURE: Mutex<Option<(&'static str, FeedFailure)>> = Mutex::new(None);
static PREVIEW_FAILURE: Mutex<Option<(&'static str, FeedFailure)>> = Mutex::new(None);

/// Each feed reports its first failure and changes of failure class independently.
fn note_feed_outcome(
    feed: &'static str,
    stage: &'static str,
    elapsed: Duration,
    error: Option<&Error>,
) {
    let state = if feed == "preview" {
        &PREVIEW_FAILURE
    } else {
        &STABLE_FAILURE
    };
    let mut previous = state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let elapsed_ms = elapsed.as_millis();
    let Some(error) = error else {
        if previous.take().is_some() {
            log::info!(target: "bycoda::app_update", "update feed recovered feed={feed} elapsed_ms={elapsed_ms}");
        }
        return;
    };
    let failure = feed_failure(error);
    if previous.replace((stage, failure)) == Some((stage, failure)) {
        return;
    }
    let proxy_env = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    log::info!(
        target: "bycoda::app_update",
        "update feed failed feed={feed} stage={stage} elapsed_ms={elapsed_ms} kind={} cause={} status={:?} io_kind={:?} os_code={:?} proxy_env={proxy_env}",
        failure.kind, failure.cause.unwrap_or("unknown"), failure.status, failure.io_kind, failure.os_code,
    );
}

/// True when `candidate` is a strictly newer semantic version than `current`.
fn is_newer(candidate: &str, current: &str) -> bool {
    match (
        semver::Version::parse(candidate),
        semver::Version::parse(current),
    ) {
        (Ok(candidate), Ok(current)) => candidate > current,
        _ => false,
    }
}

fn newer<T>(stable: Option<T>, preview: Option<T>, version: impl Fn(&T) -> &str) -> Option<T> {
    match (stable, preview) {
        (Some(stable), Some(preview)) if is_newer(version(&preview), version(&stable)) => {
            Some(preview)
        }
        (Some(stable), _) => Some(stable),
        (None, preview) => preview,
    }
}

/// Runs both feed checks concurrently, so the wait is the slower feed rather than the sum.
/// One failed feed must not hide a release the other feed offers.
async fn check_both<T>(
    stable: impl Future<Output = Result<Option<T>, String>>,
    preview: impl Future<Output = Result<Option<T>, String>>,
    version: impl Fn(&T) -> &str,
) -> Result<Option<T>, String> {
    match tokio::join!(stable, preview) {
        (Ok(stable), Ok(preview)) => Ok(newer(stable, preview, version)),
        (Ok(found), Err(_)) | (Err(_), Ok(found)) => Ok(found),
        (Err(error), Err(_)) => Err(error),
    }
}

#[tauri::command]
pub async fn app_update_check<R: Runtime>(
    webview: Webview<R>,
    preview: bool,
) -> Result<Option<UpdateMetadata>, String> {
    let update = if preview {
        let feed = Url::parse(PREVIEW_FEED_URL).map_err(|error| error.to_string())?;
        let preview_builder = webview
            .updater_builder()
            .endpoints(vec![feed])
            .map_err(|error| error.to_string())?;
        check_both(
            check(webview.updater_builder(), "stable"),
            check(preview_builder, "preview"),
            |update: &Update| update.version.as_str(),
        )
        .await?
    } else {
        check(webview.updater_builder(), "stable").await?
    };
    Ok(update.map(|update| UpdateMetadata {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

#[cfg(test)]
mod tests {
    use std::{io, time::Duration};

    use tokio::sync::Barrier;

    use super::{check_both, feed_failure, is_newer, network_cause, Error};

    #[test]
    fn classifies_transport_failures_without_keeping_source_text() {
        let handshake = Error::Io(io::Error::new(
            io::ErrorKind::InvalidData,
            "received unexpected message: got ApplicationData when expecting Handshake from private.example",
        ));
        let failure = feed_failure(&handshake);
        assert_eq!(failure.cause, Some("tls-unexpected-application-data"));
        assert_eq!(failure.io_kind, Some(io::ErrorKind::InvalidData));
        assert!(!format!("{failure:?}").contains("private.example"));
        assert_eq!(
            network_cause("invalid peer certificate: UnknownIssuer"),
            Some("tls-certificate")
        );
        assert_eq!(
            network_cause("dns error: lookup private.example"),
            Some("dns")
        );
        assert_eq!(
            network_cause("proxy authentication required"),
            Some("proxy")
        );
        assert_eq!(network_cause("https://proxy.example/tunnel"), None);
        assert_eq!(
            feed_failure(&Error::ReleaseNotFound).kind,
            "no-valid-release"
        );
    }

    fn version<'a>(candidate: &'a &'static str) -> &'a str {
        candidate
    }

    #[tokio::test]
    async fn both_feeds_are_requested_concurrently() {
        // Each mocked feed only answers once the other has started, so a sequential
        // implementation never finishes and trips the deadline.
        let barrier = Barrier::new(2);
        let stable = async {
            barrier.wait().await;
            Ok(Some("0.6.94"))
        };
        let preview = async {
            barrier.wait().await;
            Ok(Some("0.6.95-preview.1.gabc"))
        };
        let found =
            tokio::time::timeout(Duration::from_secs(5), check_both(stable, preview, version))
                .await
                .expect("feeds were not checked concurrently");
        assert_eq!(found, Ok(Some("0.6.95-preview.1.gabc")));
    }

    #[tokio::test]
    async fn a_failed_feed_does_not_hide_the_other_feed() {
        let stable = async { Err("timed out".to_string()) };
        let preview = async { Ok(Some("0.6.95-preview.1.gabc")) };
        assert_eq!(
            check_both(stable, preview, version).await,
            Ok(Some("0.6.95-preview.1.gabc"))
        );

        let stable = async { Ok(Some("0.6.94")) };
        let preview = async { Err("timed out".to_string()) };
        assert_eq!(
            check_both(stable, preview, version).await,
            Ok(Some("0.6.94"))
        );

        let stable = async { Err::<Option<&'static str>, _>("stable failed".to_string()) };
        let preview = async { Err("preview failed".to_string()) };
        assert_eq!(
            check_both(stable, preview, version).await,
            Err("stable failed".to_string())
        );
    }

    #[tokio::test]
    async fn the_newer_signed_release_wins() {
        let stable = async { Ok(Some("0.6.95")) };
        let preview = async { Ok(Some("0.6.95-preview.42.gabcdef012345")) };
        assert_eq!(
            check_both(stable, preview, version).await,
            Ok(Some("0.6.95"))
        );
    }

    #[test]
    fn preview_sorts_between_its_stable_base_and_the_next_stable() {
        assert!(is_newer("0.6.95-preview.42.gabcdef012345", "0.6.94"));
        assert!(is_newer("0.6.95", "0.6.95-preview.42.gabcdef012345"));
        assert!(is_newer(
            "0.6.95-preview.43.g012345678901",
            "0.6.95-preview.42.gffffffffffff"
        ));
        assert!(!is_newer("0.6.94", "0.6.95-preview.1.gabc"));
        assert!(!is_newer("not-a-version", "0.6.94"));
    }
}
