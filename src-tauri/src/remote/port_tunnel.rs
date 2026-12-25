//! One authenticated Host WebSocket per local TCP connection.
use super::*;
use futures_util::{SinkExt, StreamExt};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration};
use tokio_tungstenite::{
    connect_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub(super) struct Target {
    pub port: u16,
    pub address: Option<IpAddr>,
    pub tls: bool,
}

type RouteCheck = dyn Fn(&StoredMachine, bool) -> bool + Send + Sync;

pub(super) struct Channel {
    pub machine: StoredMachine,
    pub endpoint: url::Url,
    pub pin: Option<String>,
    pub current: Box<RouteCheck>,
    pub revoked: AtomicBool,
}

impl Channel {
    pub(super) fn resolve(
        app: AppHandle,
        id: String,
        environment: String,
    ) -> Result<Arc<Self>, String> {
        let state = app.state::<RemoteConnections>();
        let machine = saved_ws_machine(&app, &state, &id).map_err(native_ws_failure)?;
        require_machine_environment(&machine, Some(&environment))?;
        let route = native_ws_route(&state, &machine, true).map_err(native_ws_failure)?;
        // Read after the route was chosen: choosing it can adopt a direct route.
        let account = crate::remote_routes::account_in_use(&environment);
        let verified = route.browser_frames_endpoint()?;
        let mut endpoint = verified.clone();
        endpoint.set_path("/ws-tunnel");
        // Pin the SSH generation too, even if a replacement reuses its port.
        let lease = machine
            .ssh
            .as_ref()
            .filter(|_| account.is_none())
            .map(|target| state.tunnels.endpoint(&id, &environment, target, false))
            .transpose()?;
        if let Some(lease) = &lease {
            let actual = url::Url::parse(&lease.endpoint).map_err(|_| "Invalid SSH route")?;
            if actual.host() != endpoint.host()
                || actual.port_or_known_default() != endpoint.port_or_known_default()
            {
                return Err("SSH route changed".into());
            }
        }
        with_current_ws_machine(&app, &state, &machine, || Ok(())).map_err(native_ws_failure)?;
        let check_app = app.clone();
        Ok(Arc::new(Self {
            revoked: AtomicBool::new(false),
            machine,
            endpoint,
            pin: route.tls_ca_pin().map(str::to_owned),
            current: Box::new(move |expected, connecting| {
                let state = check_app.state::<RemoteConnections>();
                account_routes::require_machine_enabled(expected).is_ok()
                    && crate::remote_routes::account_in_use(&environment) == account
                    && lease
                        .as_ref()
                        .is_none_or(|lease| !state.tunnels.is_replaced(&id, lease))
                    && (!connecting
                        || native_ws_route(&state, expected, false).is_ok_and(|route| {
                            route.browser_frames_endpoint().as_ref() == Ok(&verified)
                        }))
                    && with_current_ws_machine(&check_app, &state, expected, || Ok(())).is_ok()
            }),
        }))
    }

    /// The Host ended this access; a listener of this channel is about to close.
    pub(super) fn is_revoked(&self) -> bool {
        self.revoked.load(Ordering::Acquire)
    }

    pub(super) async fn valid(self: &Arc<Self>, connecting: bool) -> bool {
        if self.is_revoked() {
            return false;
        }
        let channel = self.clone();
        tokio::task::spawn_blocking(move || (channel.current)(&channel.machine, connecting))
            .await
            .unwrap_or(false)
    }

    async fn connect(
        self: &Arc<Self>,
        target: Target,
        local: u16,
        busy: &mut bool,
    ) -> Option<WebSocketStream<MaybeTlsStream<TcpStream>>> {
        if !self.valid(true).await {
            return None;
        }
        let mut endpoint = self.endpoint.clone();
        endpoint
            .query_pairs_mut()
            .append_pair("mode", "port")
            .append_pair("port", &target.port.to_string())
            .append_pair("tls", if target.tls { "1" } else { "0" })
            .append_pair("local", &local.to_string());
        if let Some(ip) = target.address {
            endpoint
                .query_pairs_mut()
                .append_pair("address", &ip.to_string());
        }
        let mut request = endpoint.as_str().into_client_request().ok()?;
        let headers = request.headers_mut();
        let token = &self.machine.token;
        let mut bearer =
            tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!("Bearer {token}"))
                .ok()?;
        bearer.set_sensitive(true);
        headers.insert("Authorization", bearer);
        if let Some(proof) = device_proof::header_for(token, "GET", endpoint.path()) {
            headers.insert(device_proof::HEADER, proof.parse().ok()?);
        }
        headers.insert(
            "x-bycoda-environment",
            self.machine.environment_id.parse().ok()?,
        );
        headers.insert("Sec-WebSocket-Protocol", "bycoda.tunnel.v1".parse().ok()?);
        let config = WebSocketConfig::default()
            .max_message_size(Some(1024 * 1024))
            .max_frame_size(Some(1024 * 1024));
        let result = connect_async_tls_with_config(
            request,
            Some(config),
            true,
            pinned_tls::ws_connector(self.pin.as_deref()).ok()?,
        )
        .await;
        if let Err(tokio_tungstenite::tungstenite::Error::Http(response)) = &result {
            *busy = response.status() == 429;
            if response.status() == 401
                || response
                    .headers()
                    .get("x-bycoda-tunnel-error")
                    .is_some_and(|value| value == "disabled")
            {
                self.revoked.store(true, Ordering::Release);
            }
        }
        let (ws, _) = result.ok()?;
        self.valid(false).await.then_some(ws)
    }

    pub(super) async fn relay(self: Arc<Self>, mut tcp: TcpStream, target: Target, local: u16) {
        // A page with many files can need more connections than the Host admits at once.
        let opening = async {
            loop {
                let mut busy = false;
                let ws = self.connect(target, local, &mut busy).await;
                if ws.is_some() || !busy {
                    return ws;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        };
        let Ok(Some(ws)) = timeout(Duration::from_secs(10), opening).await else {
            finish(tcp).await;
            return;
        };
        self.pump(&mut tcp, ws).await;
        finish(tcp).await;
    }

    async fn pump(&self, tcp: &mut TcpStream, ws: WebSocketStream<MaybeTlsStream<TcpStream>>) {
        let (mut read, mut write) = tcp.split();
        let (mut send, mut receive) = ws.split();
        let upload = async {
            let mut buffer = vec![0; 64 * 1024];
            loop {
                match read.read(&mut buffer).await {
                    Ok(0) => return true,
                    Ok(n) => {
                        if send
                            .send(Message::binary(buffer[..n].to_vec()))
                            .await
                            .is_err()
                        {
                            return false;
                        }
                    }
                    Err(_) => return false,
                }
            }
        };
        let download = async {
            while let Some(Ok(message)) = receive.next().await {
                match message {
                    Message::Binary(bytes) => {
                        if write.write_all(&bytes).await.is_err() {
                            break;
                        }
                    }
                    Message::Ping(_) | Message::Pong(_) => continue,
                    Message::Close(Some(frame)) => {
                        // 1008 also covers a single rejected browser request.
                        if frame.code == tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode::Policy
                            && matches!(frame.reason.as_str(), "Connection no longer authorized." | "Disabled.") {
                            self.revoked.store(true, Ordering::Release);
                        }
                        break;
                    }
                    _ => break,
                }
            }
        };
        tokio::pin!(download);
        tokio::select! {
            eof = upload => if eof {
                // WebSockets have no write half-close. Keep the reply path open briefly.
                let _ = timeout(Duration::from_secs(2), download).await;
            },
            _ = &mut download => {}
        }
        let _ = timeout(Duration::from_millis(100), send.close()).await;
    }
}

// Shutdown before draining pending browser data so a refused upgrade delivers FIN, not RST.
pub(super) async fn finish(mut socket: TcpStream) {
    let _ = socket.shutdown().await;
    let _ = timeout(Duration::from_millis(20), async {
        let mut buffer = [0; 4096];
        while let Ok(1..) = socket.read(&mut buffer).await {}
    })
    .await;
}
