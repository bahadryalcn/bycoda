//! Binary device media socket: ordered Annex-B H.264 frames and live touch input.
//! Native preserves the saved Host route, delivers raw packets to the owning window over a Tauri
//! Channel without polling, acknowledges video packets after handoff, and enforces machine checks.
use super::*;
use futures_util::{SinkExt, StreamExt};
use tauri::{
    ipc::{Channel, Response},
    WebviewWindow,
};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{self, Duration, Instant};
use tokio_tungstenite::{
    connect_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
};

const PATH: &str = "/ws-device-media";
const PROTOCOL: &str = "bycoda.device-media.v1";
const MAX_PACKET_BYTES: usize = 4 * 1024 * 1024;
const MAX_VIEWERS: usize = 16;
const MAX_SCOPE_VALUE_LEN: usize = 512;
const MAX_OUTGOING_MESSAGE_BYTES: usize = 4 * 1024;
const OUTGOING_QUEUE_CAPACITY: usize = 128;
const VIDEO_HEADER_BYTES: usize = 18;
const KEEPALIVE_IDLE_SECS: u64 = 5;
const KEEPALIVE_PONG_SECS: u64 = 5;
const AUTHORITY_REVOKED_PACKET: &[u8] =
    b"\x02{\"type\":\"ended\",\"code\":\"DEVICE_AUTHORITY_REVOKED\",\"retry\":false}";

struct Viewer {
    window: String,
    machine_id: String,
    environment_id: String,
    outgoing: mpsc::Sender<String>,
    _close: oneshot::Sender<()>,
}

#[derive(Default)]
pub(super) struct Streams(Mutex<HashMap<String, Viewer>>);

impl Streams {
    pub(super) fn detach(&self, window: &str) {
        if let Ok(mut viewers) = self.0.lock() {
            viewers.retain(|_, viewer| viewer.window != window);
        }
    }

    pub(super) fn stop_machine(&self, machine_id: &str) {
        if let Ok(mut viewers) = self.0.lock() {
            viewers.retain(|_, viewer| viewer.machine_id != machine_id);
        }
    }

    pub(super) fn stop_environment(&self, environment_id: &str) {
        if let Ok(mut viewers) = self.0.lock() {
            viewers.retain(|_, viewer| viewer.environment_id != environment_id);
        }
    }

    pub(super) fn shutdown(&self) {
        if let Ok(mut viewers) = self.0.lock() {
            viewers.clear();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    project_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PacketKind {
    Video,
    Control,
    Invalid,
}

fn classify_packet(packet: &[u8]) -> PacketKind {
    match packet.first().copied() {
        Some(1) if packet.len() >= VIDEO_HEADER_BYTES => PacketKind::Video,
        Some(2) if packet.len() >= 2 => PacketKind::Control,
        _ => PacketKind::Invalid,
    }
}

fn validate_outgoing_message(message: &str) -> Result<(), String> {
    if message.is_empty() || message.len() > MAX_OUTGOING_MESSAGE_BYTES {
        return Err("Invalid device media message".into());
    }
    Ok(())
}

fn build_device_media_endpoint(
    base: url::Url,
    device_id: &str,
    scope: &Scope,
) -> Result<url::Url, String> {
    if device_id.is_empty()
        || device_id.len() > MAX_SCOPE_VALUE_LEN
        || device_id.chars().any(char::is_control)
    {
        return Err("Invalid device media target".into());
    }
    let mut endpoint = base;
    endpoint.set_path(PATH);
    endpoint.set_query(None);
    {
        let mut pairs = endpoint.query_pairs_mut();
        pairs.append_pair("deviceId", device_id);
        if let Some(project_id) = scope.project_id.as_deref() {
            if project_id.is_empty()
                || project_id.len() > MAX_SCOPE_VALUE_LEN
                || project_id.chars().any(char::is_control)
            {
                return Err("Invalid device media scope".into());
            }
            pairs.append_pair("projectId", project_id);
        }
    }
    Ok(endpoint)
}

#[tauri::command]
pub async fn device_media_open(
    app: AppHandle,
    window: WebviewWindow,
    machine_id: String,
    environment_id: String,
    scope: Scope,
    device_id: String,
    packets: Channel<Response>,
) -> Result<String, String> {
    let lookup_app = app.clone();
    let (machine, route) = tauri::async_runtime::spawn_blocking(move || {
        let state = lookup_app.state::<RemoteConnections>();
        let machine =
            saved_ws_machine(&lookup_app, &state, &machine_id).map_err(native_ws_failure)?;
        require_machine_environment(&machine, Some(&environment_id))?;
        let route = native_ws_route(&state, &machine, true).map_err(native_ws_failure)?;
        with_current_ws_machine(&lookup_app, &state, &machine, || Ok(()))
            .map_err(native_ws_failure)?;
        Ok::<_, String>((machine, route))
    })
    .await
    .map_err(|_| "Device media route interrupted")??;
    let endpoint =
        build_device_media_endpoint(route.browser_frames_endpoint()?, &device_id, &scope)?;
    let mut request = endpoint
        .as_str()
        .into_client_request()
        .map_err(|_| "Invalid device media route")?;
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
        PROTOCOL
            .parse()
            .map_err(|_| "Invalid device media protocol")?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_PACKET_BYTES))
        .max_frame_size(Some(MAX_PACKET_BYTES));
    let (mut socket, _) = time::timeout(
        Duration::from_secs(4),
        connect_async_tls_with_config(
            request,
            Some(config),
            true,
            pinned_tls::ws_connector(route.tls_ca_pin())?,
        ),
    )
    .await
    .map_err(|_| "Device media stream timed out")?
    .map_err(|_| "Device media stream unavailable")?;
    let state = app.state::<RemoteConnections>();
    with_current_ws_machine(&app, &state, &machine, || Ok(())).map_err(native_ws_failure)?;
    let (outgoing, mut rx) = mpsc::channel::<String>(OUTGOING_QUEUE_CAPACITY);
    let (close, stopped) = oneshot::channel();
    let id = uuid::Uuid::new_v4().to_string();
    let window_label = window.label().to_owned();
    {
        let mut viewers = state
            .device_media
            .0
            .lock()
            .map_err(|_| "Device media state unavailable")?;
        if app.get_webview_window(&window_label).is_none() || viewers.len() >= MAX_VIEWERS {
            return Err("Device media viewer unavailable".into());
        }
        viewers.insert(
            id.clone(),
            Viewer {
                window: window_label.clone(),
                machine_id: machine.id.clone(),
                environment_id: machine.environment_id.clone(),
                outgoing,
                _close: close,
            },
        );
    }
    let viewer_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let mut stopped = stopped;
        let mut check_tick = time::interval(Duration::from_secs(1));
        check_tick.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        check_tick.tick().await;
        let mut last_rx = Instant::now();
        let mut ping_sent_at: Option<Instant> = None;
        loop {
            tokio::select! {
                _ = &mut stopped => {
                    let _ = time::timeout(Duration::from_millis(100), socket.close(None)).await;
                    break;
                }
                outgoing = rx.recv() => {
                    let Some(message) = outgoing else {
                        break;
                    };
                    if !matches!(
                        time::timeout(
                            Duration::from_secs(1),
                            socket.send(Message::Text(message.into()))
                        )
                        .await,
                        Ok(Ok(()))
                    ) {
                        break;
                    }
                }
                _ = check_tick.tick() => {
                    if app.get_webview_window(&window_label).is_none() {
                        break;
                    }
                    let check_app = app.clone();
                    let expected = machine.clone();
                    let current = tauri::async_runtime::spawn_blocking(move || {
                        let state = check_app.state::<RemoteConnections>();
                        account_routes::require_machine_enabled(&expected).is_ok()
                            && with_current_ws_machine(&check_app, &state, &expected, || Ok(()))
                                .is_ok()
                    })
                    .await;
                    if !matches!(current, Ok(true)) {
                        let _ = packets.send(Response::new(AUTHORITY_REVOKED_PACKET.to_vec()));
                        break;
                    }
                    if let Some(sent_at) = ping_sent_at {
                        if sent_at.elapsed() >= Duration::from_secs(KEEPALIVE_PONG_SECS) {
                            break;
                        }
                    } else if last_rx.elapsed() >= Duration::from_secs(KEEPALIVE_IDLE_SECS) {
                        if !matches!(
                            time::timeout(
                                Duration::from_secs(1),
                                socket.send(Message::Ping(Vec::new().into()))
                            )
                            .await,
                            Ok(Ok(()))
                        ) {
                            break;
                        }
                        ping_sent_at = Some(Instant::now());
                    }
                }
                incoming = socket.next() => {
                    match incoming {
                        Some(Ok(Message::Binary(packet))) => {
                            last_rx = Instant::now();
                            ping_sent_at = None;
                            let kind = classify_packet(&packet);
                            if kind == PacketKind::Invalid {
                                break;
                            }
                            if packets.send(Response::new(packet.to_vec())).is_err() {
                                break;
                            }
                            if kind == PacketKind::Video
                                && !matches!(
                                    time::timeout(
                                        Duration::from_secs(1),
                                        socket.send(Message::Binary(vec![0].into()))
                                    )
                                    .await,
                                    Ok(Ok(()))
                                )
                            {
                                break;
                            }
                        }
                        Some(Ok(Message::Ping(bytes))) => {
                            last_rx = Instant::now();
                            ping_sent_at = None;
                            if !matches!(
                                time::timeout(
                                    Duration::from_secs(1),
                                    socket.send(Message::Pong(bytes))
                                )
                                .await,
                                Ok(Ok(()))
                            ) {
                                break;
                            }
                        }
                        Some(Ok(Message::Pong(_))) => {
                            last_rx = Instant::now();
                            ping_sent_at = None;
                        }
                        _ => break,
                    }
                }
            }
        }
        let _ = packets.send(Response::new(Vec::new()));
        if let Ok(mut viewers) = app.state::<RemoteConnections>().device_media.0.lock() {
            viewers.remove(&viewer_id);
        }
    });
    Ok(id)
}

#[tauri::command]
pub fn device_media_send(
    window: WebviewWindow,
    state: State<'_, RemoteConnections>,
    media_id: String,
    message: String,
) -> Result<(), String> {
    validate_outgoing_message(&message)?;
    let outgoing = {
        let viewers = state
            .device_media
            .0
            .lock()
            .map_err(|_| "Device media state unavailable")?;
        viewers
            .get(&media_id)
            .filter(|viewer| viewer.window == window.label())
            .map(|viewer| viewer.outgoing.clone())
            .ok_or_else(|| "Device media stream ended".to_owned())?
    };
    outgoing.try_send(message).map_err(|error| match error {
        mpsc::error::TrySendError::Full(_) => "Device media send queue is full".to_owned(),
        mpsc::error::TrySendError::Closed(_) => "Device media stream ended".to_owned(),
    })
}

#[tauri::command]
pub fn device_media_close(
    window: WebviewWindow,
    state: State<'_, RemoteConnections>,
    media_id: String,
) {
    if let Ok(mut viewers) = state.device_media.0.lock() {
        if viewers
            .get(&media_id)
            .is_some_and(|viewer| viewer.window == window.label())
        {
            viewers.remove(&media_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_viewer(window: &str, machine_id: &str, environment_id: &str) -> Viewer {
        let (outgoing, _rx) = mpsc::channel(4);
        let (close, _stopped) = oneshot::channel();
        Viewer {
            window: window.to_owned(),
            machine_id: machine_id.to_owned(),
            environment_id: environment_id.to_owned(),
            outgoing,
            _close: close,
        }
    }

    #[test]
    fn builds_endpoint_with_device_and_optional_project_scope() {
        let base = url::Url::parse("wss://host.example:4443/ws-browser-frames").unwrap();
        let scoped = build_device_media_endpoint(
            base.clone(),
            "emulator-5554",
            &Scope {
                project_id: Some("proj-1".into()),
            },
        )
        .unwrap();
        assert_eq!(scoped.path(), "/ws-device-media");
        assert_eq!(
            scoped.query(),
            Some("deviceId=emulator-5554&projectId=proj-1")
        );

        let unscoped =
            build_device_media_endpoint(base.clone(), "ios:ABCD", &Scope { project_id: None })
                .unwrap();
        assert_eq!(unscoped.query(), Some("deviceId=ios%3AABCD"));

        assert!(
            build_device_media_endpoint(base.clone(), "", &Scope { project_id: None }).is_err()
        );
        assert!(build_device_media_endpoint(
            base.clone(),
            "bad\ndevice",
            &Scope { project_id: None },
        )
        .is_err());
        assert!(build_device_media_endpoint(
            base,
            "emulator-5554",
            &Scope {
                project_id: Some(String::new()),
            },
        )
        .is_err());
    }

    #[test]
    fn classifies_video_and_control_packets_and_rejects_malformed_ones() {
        let mut video = vec![0u8; VIDEO_HEADER_BYTES];
        video[0] = 1;
        assert_eq!(classify_packet(&video), PacketKind::Video);
        assert_eq!(
            classify_packet(&video[..VIDEO_HEADER_BYTES - 1]),
            PacketKind::Invalid
        );
        assert_eq!(classify_packet(b"\x02{}"), PacketKind::Control);
        assert_eq!(classify_packet(b"\x02"), PacketKind::Invalid);
        assert_eq!(classify_packet(b"\x03hello"), PacketKind::Invalid);
        assert_eq!(classify_packet(&[]), PacketKind::Invalid);
    }

    #[test]
    fn validates_outgoing_message_bounds() {
        assert!(validate_outgoing_message("{\"type\":\"keyframe\"}").is_ok());
        assert!(validate_outgoing_message("").is_err());
        assert!(validate_outgoing_message(&"a".repeat(MAX_OUTGOING_MESSAGE_BYTES + 1)).is_err());
    }

    #[test]
    fn streams_detach_and_retire_only_matching_viewers() {
        let streams = Streams::default();
        {
            let mut map = streams.0.lock().unwrap();
            map.insert("a".into(), test_viewer("main", "m1", "e1"));
            map.insert("b".into(), test_viewer("tools", "m1", "e1"));
            map.insert("c".into(), test_viewer("tools", "m2", "e2"));
        }
        streams.detach("main");
        assert!(!streams.0.lock().unwrap().contains_key("a"));
        assert_eq!(streams.0.lock().unwrap().len(), 2);

        streams.stop_machine("m1");
        assert!(!streams.0.lock().unwrap().contains_key("b"));
        assert!(streams.0.lock().unwrap().contains_key("c"));

        streams.stop_environment("e2");
        assert!(streams.0.lock().unwrap().is_empty());
    }
}
