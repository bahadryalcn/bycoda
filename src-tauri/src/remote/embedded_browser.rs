//! Connection of one native browser page to this computer's Host, which then drives that page.
//! It hands over full control of a page, so it only ever goes to the desktop's own local Host.
use super::*;
use futures_util::{SinkExt, StreamExt};
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::{
    net::TcpStream,
    sync::mpsc,
    time::{self, Duration, Instant},
};
use tokio_tungstenite::{
    connect_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

const PATH: &str = "/ws-embedded-browser";
const PROTOCOL: &str = "bycoda.embedded-browser.v1";
/// One DevTools reply, such as a full-size screenshot, is a single message.
const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;
const SEND_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    pub(crate) machine_id: String,
    pub(crate) environment_id: String,
    pub(crate) project_id: Option<String>,
    pub(crate) session_id: Option<String>,
    pub(crate) owner_presentation_scope: Option<String>,
}

/// Messages waiting for the Host. A Host that stops reading loses the connection, not memory.
#[derive(Clone)]
pub(crate) struct Outbox {
    messages: mpsc::UnboundedSender<String>,
    queued: Arc<AtomicUsize>,
}

pub(crate) struct Outgoing {
    messages: mpsc::UnboundedReceiver<String>,
    queued: Arc<AtomicUsize>,
}

pub(crate) fn outbox() -> (Outbox, Outgoing) {
    let (sender, receiver) = mpsc::unbounded_channel();
    let queued = Arc::new(AtomicUsize::new(0));
    (
        Outbox {
            messages: sender,
            queued: queued.clone(),
        },
        Outgoing {
            messages: receiver,
            queued,
        },
    )
}

impl Outbox {
    /// False when the connection must be given up.
    pub(crate) fn send(&self, message: String) -> bool {
        let size = message.len();
        // One message of any allowed size always fits an empty queue.
        size <= MAX_MESSAGE_BYTES
            && self.queued.fetch_add(size, Ordering::Relaxed) <= MAX_MESSAGE_BYTES
            && self.messages.send(message).is_ok()
    }
}

/// Only this computer's own Host may hold a native page, and only over the desktop's own link.
fn admitted(machine: &StoredMachine, environment_id: &str) -> bool {
    machine.local_host
        && is_local_sync(machine, "")
        && require_machine_environment(machine, Some(environment_id)).is_ok()
}

fn endpoint(base: url::Url, scope: &Scope) -> Option<url::Url> {
    let conversation = scope.project_id.is_some()
        && scope.session_id.is_some()
        && scope.owner_presentation_scope.is_none();
    let owner = scope.owner_presentation_scope.is_some()
        && scope.project_id.is_none()
        && scope.session_id.is_none();
    if !conversation && !owner {
        return None;
    }
    let mut endpoint = base;
    endpoint.set_path(PATH);
    endpoint.set_query(None);
    for (key, value) in [
        ("projectId", &scope.project_id),
        ("sessionId", &scope.session_id),
        ("ownerPresentationScope", &scope.owner_presentation_scope),
    ] {
        if let Some(value) = value {
            if value.is_empty() || value.len() > 512 {
                return None;
            }
            endpoint.query_pairs_mut().append_pair(key, value);
        }
    }
    Some(endpoint)
}

fn local_machine(app: &AppHandle, scope: &Scope) -> Option<StoredMachine> {
    let state = app.state::<RemoteConnections>();
    saved_ws_machine(app, &state, &scope.machine_id)
        .ok()
        .filter(|machine| admitted(machine, &scope.environment_id))
}

/// Whether this scope lives on this computer's Host and names exactly one page.
pub(crate) async fn is_local(app: &AppHandle, scope: &Scope) -> bool {
    let (app, scope) = (app.clone(), scope.clone());
    tauri::async_runtime::spawn_blocking(move || {
        local_machine(&app, &scope).is_some_and(|machine| {
            machine
                .endpoint
                .parse()
                .is_ok_and(|base| endpoint(base, &scope).is_some())
        })
    })
    .await
    .unwrap_or(false)
}

pub(crate) struct Connection {
    app: AppHandle,
    machine: StoredMachine,
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

pub(crate) async fn connect(app: &AppHandle, scope: &Scope) -> Result<Connection, String> {
    let (lookup_app, lookup_scope) = (app.clone(), scope.clone());
    let (machine, route) = tauri::async_runtime::spawn_blocking(move || {
        let machine = local_machine(&lookup_app, &lookup_scope).ok_or("Host is not connected")?;
        let state = lookup_app.state::<RemoteConnections>();
        let route = native_ws_route(&state, &machine, true).map_err(native_ws_failure)?;
        Ok::<_, String>((machine, route))
    })
    .await
    .map_err(|_| "Browser route interrupted")??;
    let endpoint =
        endpoint(route.browser_frames_endpoint()?, scope).ok_or("Invalid browser scope")?;
    // Another route of the same machine, such as an account route, is not this computer's Host.
    if !matches!(endpoint.host_str(), Some("127.0.0.1" | "localhost")) {
        return Err("Host is not on this computer".into());
    }
    let mut request = endpoint
        .as_str()
        .into_client_request()
        .map_err(|_| "Invalid browser route")?;
    let headers = request.headers_mut();
    headers.insert(
        "Authorization",
        format!("Bearer {}", machine.token)
            .parse()
            .map_err(|_| "Invalid Host credential")?,
    );
    if let Some(proof) = device_proof::header_for(&machine.token, "GET", endpoint.path()) {
        headers.insert(
            device_proof::HEADER,
            proof.parse().map_err(|_| "Invalid device proof")?,
        );
    }
    headers.insert(
        "x-bycoda-environment",
        machine
            .environment_id
            .parse()
            .map_err(|_| "Invalid Host identity")?,
    );
    headers.insert(
        "Sec-WebSocket-Protocol",
        PROTOCOL.parse().map_err(|_| "Invalid browser protocol")?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_MESSAGE_BYTES));
    let (socket, _) = time::timeout(
        Duration::from_secs(4),
        connect_async_tls_with_config(
            request,
            Some(config),
            true,
            pinned_tls::ws_connector(route.tls_ca_pin())?,
        ),
    )
    .await
    .map_err(|_| "Browser connection timed out")?
    .map_err(|_| "Browser connection unavailable")?;
    Ok(Connection {
        app: app.clone(),
        machine,
        socket,
    })
}

impl Connection {
    /// Carries messages until either side ends or the machine loses its authority.
    pub(crate) async fn run(self, mut outgoing: Outgoing, received: impl Fn(String)) {
        let (mut sink, mut stream) = self.socket.split();
        let mut check = time::interval(Duration::from_secs(1));
        check.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        let mut heard = Instant::now();
        loop {
            let message = tokio::select! {
                queued = outgoing.messages.recv() => {
                    let Some(text) = queued else { break };
                    outgoing.queued.fetch_sub(text.len(), Ordering::Relaxed);
                    Message::Text(text.into())
                }
                incoming = stream.next() => {
                    heard = Instant::now();
                    match incoming {
                        Some(Ok(Message::Text(text))) => received(text.to_string()),
                        Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                        _ => break,
                    }
                    continue;
                }
                _ = check.tick() => {
                    let (app, expected) = (self.app.clone(), self.machine.clone());
                    let current = tauri::async_runtime::spawn_blocking(move || {
                        let state = app.state::<RemoteConnections>();
                        account_routes::require_machine_enabled(&expected).is_ok()
                            && with_current_ws_machine(&app, &state, &expected, || Ok(())).is_ok()
                    })
                    .await;
                    if !matches!(current, Ok(true)) || heard.elapsed() > Duration::from_secs(20) {
                        break;
                    }
                    if heard.elapsed() < Duration::from_secs(5) {
                        continue;
                    }
                    Message::Ping(Vec::new().into())
                }
            };
            if !matches!(
                time::timeout(SEND_TIMEOUT, sink.send(message)).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
        let _ = time::timeout(Duration::from_millis(100), sink.close()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(project: Option<&str>, session: Option<&str>, owner: Option<&str>) -> Scope {
        Scope {
            machine_id: "m".into(),
            environment_id: "e".into(),
            project_id: project.map(Into::into),
            session_id: session.map(Into::into),
            owner_presentation_scope: owner.map(Into::into),
        }
    }

    #[test]
    fn a_page_belongs_to_one_conversation_or_one_owner_view() {
        let base = || url::Url::parse("ws://127.0.0.1:4000/ws-browser-frames?old=1").unwrap();
        let conversation = endpoint(base(), &scope(Some("a b"), Some("s&1"), None)).unwrap();
        assert_eq!(conversation.path(), PATH);
        assert_eq!(conversation.query(), Some("projectId=a+b&sessionId=s%261"));
        assert_eq!(
            endpoint(base(), &scope(None, None, Some("view")))
                .unwrap()
                .query(),
            Some("ownerPresentationScope=view")
        );
        let long = "x".repeat(513);
        for refused in [
            scope(None, None, None),
            scope(Some("p"), None, None),
            scope(None, Some("s"), None),
            scope(Some("p"), Some("s"), Some("view")),
            scope(Some("p"), Some(""), None),
            scope(None, None, Some(&long)),
        ] {
            assert!(endpoint(base(), &refused).is_none(), "{refused:?}");
        }
    }

    #[test]
    fn only_this_computers_own_host_is_admitted() {
        let machine = |local: bool, endpoint: &str| -> StoredMachine {
            serde_json::from_value(serde_json::json!({
                "id": "m", "name": "PC", "endpoint": endpoint, "token": "t",
                "environmentId": "e", "localHost": local,
            }))
            .unwrap()
        };
        assert!(admitted(&machine(true, "http://127.0.0.1:4000"), "e"));
        assert!(!admitted(&machine(true, "http://127.0.0.1:4000"), "other"));
        assert!(!admitted(&machine(false, "http://127.0.0.1:4000"), "e"));
        assert!(!admitted(&machine(true, "https://host.example"), "e"));
    }

    #[test]
    fn a_host_that_stops_reading_ends_the_connection() {
        let (outbox, mut outgoing) = outbox();
        assert!(outbox.send("a".repeat(MAX_MESSAGE_BYTES)));
        assert!(outbox.send("b".into()));
        assert!(!outbox.send("c".into()));
        assert_eq!(
            outgoing.messages.try_recv().unwrap().len(),
            MAX_MESSAGE_BYTES
        );
    }
}
