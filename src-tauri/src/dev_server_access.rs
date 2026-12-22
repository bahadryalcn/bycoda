//! Loopback listeners for development links. HTTP policy belongs to the owning Host.
use super::port_tunnel::{finish, Channel, Target};
use super::{ws_fingerprint, RemoteConnections};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{timeout, Duration, Instant};

const IDLE: Duration = Duration::from_secs(15 * 60);
const MAX_CONNECTIONS: usize = 32;
const MAX_LISTENERS: usize = 32;
const V4: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const V6: IpAddr = IpAddr::V6(Ipv6Addr::LOCALHOST);

struct Listener {
    channel: Arc<Channel>,
    machine: String,
    environment: String,
    port: u16,
    touched: watch::Sender<Instant>,
}

#[derive(Default)]
pub(super) struct Listeners {
    opening: tokio::sync::Mutex<()>,
    entries: Mutex<HashMap<(String, Target), Listener>>,
}

impl Listeners {
    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<(String, Target), Listener>> {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn stop_machine(&self, id: &str) {
        self.entries().retain(|_, entry| entry.machine != id);
    }

    pub(super) fn stop_environment(&self, id: &str) {
        self.entries().retain(|_, entry| entry.environment != id);
    }

    pub(super) fn shutdown(&self) {
        self.entries().clear();
    }

    async fn open(
        &self,
        channel: &Arc<Channel>,
        target: Target,
        siblings: Vec<u16>,
    ) -> Result<u16, String> {
        let key = format!("{}:{}", ws_fingerprint(&channel.machine), channel.endpoint);
        let port = self
            .listen(channel, &key, target, false)
            .await
            .ok_or("Development server listener unavailable")?;
        let mut seen = HashSet::from([0, target.port]);
        for port in siblings
            .into_iter()
            .filter(|port| seen.insert(*port))
            .take(8)
        {
            let sibling = Target {
                port,
                tls: false,
                address: None,
            };
            self.listen(channel, &key, sibling, true).await;
        }
        Ok(port)
    }

    async fn listen(
        &self,
        channel: &Arc<Channel>,
        key: &str,
        target: Target,
        same_only: bool,
    ) -> Option<u16> {
        let _opening = self.opening.lock().await;
        let key = (key.to_owned(), target);
        {
            let mut entries = self.entries();
            entries.retain(|_, entry| !entry.touched.is_closed() && !entry.channel.is_revoked());
            if let Some(entry) = entries.get(&key) {
                if same_only && entry.port != target.port {
                    return None;
                }
                entry.touched.send(Instant::now()).ok()?;
                return Some(entry.port);
            }
            if entries.len() >= MAX_LISTENERS {
                // An opened link always wins; a sibling never closes someone else's page.
                if same_only {
                    return None;
                }
                let oldest = entries
                    .iter()
                    .min_by_key(|(_, entry)| *entry.touched.borrow())
                    .map(|(key, _)| key.clone())?;
                entries.remove(&oldest);
            }
        }
        let (v4, v6) = match same_port(target.port).await {
            Some(pair) => pair,
            None if same_only => return None,
            None => free_port().await?,
        };
        let port = v4.local_addr().ok()?.port();
        let (touched, lease) = watch::channel(Instant::now());
        self.entries().insert(
            key,
            Listener {
                channel: channel.clone(),
                machine: channel.machine.id.clone(),
                environment: channel.machine.environment_id.clone(),
                port,
                touched,
            },
        );
        tokio::spawn(serve(channel.clone(), target, port, v4, v6, lease));
        Some(port)
    }
}

async fn busy(ip: IpAddr, port: u16) -> bool {
    matches!(
        timeout(Duration::from_millis(100), TcpStream::connect((ip, port))).await,
        Ok(Ok(_))
    )
}

async fn same_port(port: u16) -> Option<(TcpListener, Option<TcpListener>)> {
    // On Windows a specific bind can succeed over a wildcard listener.
    let (ipv4, ipv6) = tokio::join!(busy(V4, port), busy(V6, port));
    if ipv4 || ipv6 {
        return None;
    }
    let v4 = TcpListener::bind((V4, port)).await.ok()?;
    let v6 = match TcpListener::bind((V6, port)).await {
        Ok(listener) => Some(listener),
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => return None,
        Err(_) if TcpListener::bind((V6, 0)).await.is_err() => None,
        Err(_) => return None,
    };
    Some((v4, v6))
}

/** Any free port on both loopback families: a browser may resolve `localhost` to `::1` first. */
async fn free_port() -> Option<(TcpListener, Option<TcpListener>)> {
    for _ in 0..16 {
        let v4 = TcpListener::bind((V4, 0)).await.ok()?;
        match TcpListener::bind((V6, v4.local_addr().ok()?.port())).await {
            Ok(v6) => return Some((v4, Some(v6))),
            Err(_) if TcpListener::bind((V6, 0)).await.is_err() => return Some((v4, None)),
            Err(_) => {}
        }
    }
    None
}

async fn refuse_over_capacity(mut socket: TcpStream) {
    let _ = timeout(Duration::from_millis(100), socket.write_all(b"HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nThe private development server connection is busy. Retry in a moment.\n")).await;
    finish(socket).await;
}

async fn serve(
    channel: Arc<Channel>,
    target: Target,
    port: u16,
    v4: TcpListener,
    v6: Option<TcpListener>,
    mut lease: watch::Receiver<Instant>,
) {
    let mut clients = JoinSet::new();
    let mut check = tokio::time::interval(Duration::from_secs(1));
    let mut touched = Instant::now();
    loop {
        let accepted = tokio::select! {
            changed = lease.changed() => {
                if changed.is_err() { break; }
                touched = *lease.borrow_and_update();
                continue;
            },
            _ = check.tick() => {
                if (clients.is_empty() && touched.elapsed() >= IDLE) || !channel.valid(false).await { break; }
                continue;
            },
            Some(_) = clients.join_next(), if !clients.is_empty() => {
                touched = Instant::now();
                continue;
            },
            socket = v4.accept() => socket,
            socket = async { v6.as_ref().unwrap().accept().await }, if v6.is_some() => socket,
        };
        let (socket, _) = match accepted {
            Ok(accepted) => accepted,
            // The browser gave up before the accept; the listener itself is fine.
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(_) => break,
        };
        if clients.len() >= MAX_CONNECTIONS {
            // Plain HTTP inside a TLS handshake would read as a broken certificate.
            if !target.tls {
                tokio::spawn(refuse_over_capacity(socket));
            }
        } else {
            clients.spawn(channel.clone().relay(socket, target, port));
        }
    }
    // Dropping the set also cancels stalled handshakes and blocked writes.
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    url: String,
    local_port: u16,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn remote_dev_server_url(
    app: AppHandle,
    machine_id: String,
    environment_id: String,
    port: u16,
    address: Option<IpAddr>,
    tls: bool,
    url: String,
    siblings: Vec<u16>,
) -> Result<Link, String> {
    let mut url = url::Url::parse(&url).map_err(|_| "Invalid development server URL")?;
    if port == 0
        || url.scheme() != if tls { "https" } else { "http" }
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(port)
    {
        return Err("Invalid development server URL".into());
    }
    let lookup = app.clone();
    let channel =
        tokio::task::spawn_blocking(move || Channel::resolve(lookup, machine_id, environment_id))
            .await
            .map_err(|_| "Host lookup interrupted")??;
    let target = Target { port, address, tls };
    let local_port = app
        .state::<RemoteConnections>()
        .dev_listeners
        .open(&channel, target, siblings)
        .await?;
    // Apps that choose a tenant from `name.localhost` keep that name; browsers resolve it here.
    if !url
        .host_str()
        .is_some_and(|host| host.ends_with(".localhost"))
    {
        url.set_host(Some("localhost"))
            .map_err(|_| "Invalid local host")?;
    }
    url.set_port(Some(local_port))
        .map_err(|_| "Invalid local port")?;
    Ok(Link {
        url: url.into(),
        local_port,
    })
}

#[cfg(test)]
#[path = "dev_server_access_ws_tests.rs"]
mod ws_tests;
