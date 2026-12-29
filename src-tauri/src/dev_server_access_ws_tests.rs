use super::*;
use crate::remote::{same_request_route, StoredMachine};
use futures_util::{SinkExt, StreamExt};
use tokio::io::AsyncReadExt;
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{Request, Response},
        Message,
    },
};

fn channel(host: u16, id: &str) -> Arc<Channel> {
    let machine = StoredMachine {
        id: id.into(),
        name: "Fixture".into(),
        endpoint: format!("http://127.0.0.1:{host}"),
        environment_id: "fixture".into(),
        token: "test-credential".into(),
        ssh: None,
        local_host: false,
        proof_seed: None,
        tls_ca_pin: None,
    };
    Arc::new(Channel {
        revoked: Default::default(),
        machine,
        endpoint: format!("ws://127.0.0.1:{host}/ws-tunnel").parse().unwrap(),
        pin: None,
        current: Box::new(|_, _| true),
    })
}

fn target(port: u16) -> Target {
    Target {
        port,
        address: None,
        tls: false,
    }
}

async fn listen(ip: IpAddr) -> TcpListener {
    TcpListener::bind((ip, 0)).await.unwrap()
}

fn port(listener: &TcpListener) -> u16 {
    listener.local_addr().unwrap().port()
}

#[tokio::test]
async fn same_port_localhost_reuses_only_the_same_machine_channel() {
    let host = listen(V4).await;
    let listeners = Listeners::default();
    let first = channel(port(&host), "first");
    let target = target(port(&listen(V4).await));
    let local = listeners.open(&first, target, vec![]).await.unwrap();
    assert_eq!(local, target.port);
    assert_eq!(listeners.open(&first, target, vec![]).await.unwrap(), local);
    TcpStream::connect(("localhost", local)).await.unwrap();
    TcpStream::connect((V4, local)).await.unwrap();
    if TcpListener::bind((V6, 0)).await.is_ok() {
        TcpStream::connect((V6, local)).await.unwrap();
    }
    let second = channel(port(&host), "second");
    assert_ne!(
        listeners.open(&second, target, vec![]).await.unwrap(),
        local
    );
}

#[tokio::test]
async fn never_shadows_a_wildcard_or_loopback_listener() {
    let listeners = Listeners::default();
    let host = listen(V4).await;
    let channel = channel(port(&host), "first");
    for ip in [IpAddr::V4(Ipv4Addr::UNSPECIFIED), V4, V6] {
        let held = match TcpListener::bind((ip, 0)).await {
            Err(_) if ip == V6 => continue,
            result => result.unwrap(),
        };
        let local = listeners
            .open(&channel, target(port(&held)), vec![])
            .await
            .unwrap();
        assert_ne!(local, port(&held));
        TcpStream::connect((V4, local)).await.unwrap();
    }
}

#[tokio::test]
async fn busy_siblings_get_no_fallback_and_only_eight_are_attempted() {
    let host = listen(V4).await;
    let channel = channel(port(&host), "first");
    let listeners = Listeners::default();
    let mut reserved = Vec::new();
    for _ in 0..10 {
        reserved.push(listen(V4).await);
    }
    let mut ports: Vec<_> = reserved.iter().map(port).collect();
    let main = target(ports.pop().unwrap());
    drop(reserved);
    listeners
        .open(&channel, main, vec![port(&host)])
        .await
        .unwrap();
    assert_eq!(listeners.entries().len(), 1);
    listeners.open(&channel, main, ports.clone()).await.unwrap();
    let entries = listeners.entries();
    assert_eq!(entries.len(), 9);
    for p in &ports[..8] {
        assert!(entries.values().any(|entry| entry.port == *p));
    }
}

#[tokio::test]
// Tungstenite fixes the callback's error type to its HTTP response.
#[allow(clippy::result_large_err)]
async fn browser_upgrade_and_binary_data_survive_half_close() {
    timeout(Duration::from_secs(5), async {
        let host = listen(V4).await;
        let listeners = Listeners::default();
        let channel = channel(port(&host), "first");
        let target = Target { address: Some(V6), ..target(port(&listen(V4).await)) };
        let local = listeners.open(&channel, target, vec![]).await.unwrap();
        let mut browser = TcpStream::connect((V4, local)).await.unwrap();
        let (tcp, _) = host.accept().await.unwrap();
        let mut ws = accept_hdr_async(tcp, |request: &Request, mut response: Response| {
            assert_eq!(request.uri().to_string(), format!("/ws-tunnel?mode=port&port={}&tls=0&local={local}&address=%3A%3A1", target.port));
            assert_eq!(request.headers()["authorization"], "Bearer test-credential");
            assert_eq!(request.headers()["x-bycoda-environment"], "fixture");
            assert_eq!(request.headers()["sec-websocket-protocol"], "bycoda.tunnel.v1");
            response.headers_mut().insert("sec-websocket-protocol", "bycoda.tunnel.v1".parse().unwrap());
            Ok(response)
        }).await.unwrap();
        let request = format!("GET /hmr HTTP/1.1\r\nHost: localhost:{local}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
        browser.write_all(request.as_bytes()).await.unwrap();
        let mut received = Vec::new();
        while received.len() < request.len() {
            received.extend_from_slice(&ws.next().await.unwrap().unwrap().into_data());
        }
        assert_eq!(received, request.as_bytes());
        let switching = b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
        ws.send(Message::binary(switching.to_vec())).await.unwrap();
        let mut head = vec![0; switching.len()];
        browser.read_exact(&mut head).await.unwrap();
        assert_eq!(head, switching);
        let payload = [0x82, 0x82, 1, 2, 3, 4, 0xff, 0];
        browser.write_all(&payload).await.unwrap();
        browser.shutdown().await.unwrap();
        assert_eq!(&ws.next().await.unwrap().unwrap().into_data()[..], &payload);
        ws.send(Message::binary(vec![0x82, 2, 0xfe, 2])).await.unwrap();
        ws.close(None).await.unwrap();
        let mut reply = Vec::new();
        browser.read_to_end(&mut reply).await.unwrap();
        assert_eq!(reply, [0x82, 2, 0xfe, 2]);
    }).await.unwrap();
}

#[tokio::test]
async fn refused_upgrade_closes_without_injecting_http_into_tls() {
    timeout(Duration::from_secs(5), async {
        let host = listen(V4).await;
        let channel = channel(port(&host), "first");
        let listeners = Listeners::default();
        let local = listeners
            .open(
                &channel,
                Target {
                    tls: true,
                    ..target(port(&listen(V4).await))
                },
                vec![],
            )
            .await
            .unwrap();
        let mut browser = TcpStream::connect((V4, local)).await.unwrap();
        browser.write_all(&[0x16, 3, 1]).await.unwrap();
        let (mut tcp, _) = host.accept().await.unwrap();
        let mut data = [0; 4096];
        let n = tcp.read(&mut data).await.unwrap();
        assert!(String::from_utf8_lossy(&data[..n]).contains("&tls=1&"));
        tcp.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
        assert_eq!(browser.read(&mut data).await.unwrap(), 0);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn host_revocation_retires_listener_after_clean_eof() {
    timeout(Duration::from_secs(6), async {
        let host = listen(V4).await;
        let channel = channel(port(&host), "first");
        let listeners = Listeners::default();
        let target = target(port(&listen(V4).await));
        let local = listeners.open(&channel, target, vec![]).await.unwrap();
        let touched = listeners.entries().values().next().unwrap().touched.clone();
        let mut browser = TcpStream::connect((V4, local)).await.unwrap();
        let (mut tcp, _) = host.accept().await.unwrap();
        let mut data = [0; 4096];
        assert!(tcp.read(&mut data).await.unwrap() > 0);
        tcp.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
        assert_eq!(browser.read(&mut data).await.unwrap(), 0);
        touched.closed().await;
        assert!(TcpStream::connect((V4, local)).await.is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn replacing_credentials_ends_listener_and_pending_handshake() {
    timeout(Duration::from_secs(5), async {
        let host = listen(V4).await;
        let mut channel = channel(port(&host), "first");
        let saved = Arc::new(Mutex::new(channel.machine.clone()));
        let store = saved.clone();
        Arc::get_mut(&mut channel).unwrap().current =
            Box::new(move |expected, _| same_request_route(expected, &store.lock().unwrap()));
        let listeners = Listeners::default();
        let local = listeners
            .open(&channel, target(port(&listen(V4).await)), vec![])
            .await
            .unwrap();
        let mut browser = TcpStream::connect((V4, local)).await.unwrap();
        let (_pending, _) = host.accept().await.unwrap();
        saved.lock().unwrap().token = "replacement".into();
        assert_eq!(browser.read(&mut [0]).await.unwrap(), 0);
        assert!(TcpStream::connect((V4, local)).await.is_err());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn full_listener_answers_with_retryable_503() {
    let listener = listen(V4).await;
    let mut browser = TcpStream::connect((V4, port(&listener))).await.unwrap();
    browser.write_all(b"GET / HTTP/1.1\r\n\r\n").await.unwrap();
    refuse_over_capacity(listener.accept().await.unwrap().0).await;
    let mut reply = String::new();
    browser.read_to_string(&mut reply).await.unwrap();
    assert!(reply.starts_with("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 1\r\n"));
}

#[tokio::test]
async fn a_busy_port_falls_back_to_a_free_one_on_both_loopback_families() {
    let held = listen(V4).await;
    let listeners = Listeners::default();
    let local = listeners
        .open(&channel(9, "first"), target(port(&held)), vec![])
        .await
        .unwrap();
    assert_ne!(local, port(&held));
    TcpStream::connect((V4, local)).await.unwrap();
    if TcpListener::bind((V6, 0)).await.is_ok() {
        TcpStream::connect((V6, local)).await.unwrap();
    }
}

#[tokio::test]
async fn a_revoked_listener_is_not_handed_out_again() {
    let held = listen(V4).await;
    let listeners = Listeners::default();
    let target = target(port(&held));
    let ended = channel(9, "first");
    let old = listeners.open(&ended, target, vec![]).await.unwrap();
    ended
        .revoked
        .store(true, std::sync::atomic::Ordering::Release);
    let new = listeners
        .open(&channel(9, "first"), target, vec![])
        .await
        .unwrap();
    assert_ne!(new, old);
}

#[tokio::test]
async fn a_host_at_its_connection_limit_is_asked_again() {
    timeout(Duration::from_secs(5), async {
        let host = listen(V4).await;
        let listeners = Listeners::default();
        let target = target(port(&listen(V4).await));
        let channel = channel(port(&host), "first");
        let local = listeners.open(&channel, target, vec![]).await.unwrap();
        let _browser = TcpStream::connect((V4, local)).await.unwrap();
        for _ in 0..2 {
            let (mut tcp, _) = host.accept().await.unwrap();
            assert!(tcp.read(&mut [0; 4096]).await.unwrap() > 0);
            tcp.write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_new_link_opens_at_the_listener_cap_by_ending_the_oldest() {
    let channel = channel(9, "first");
    let listeners = Listeners::default();
    // Held programs make every link use its own free port, so nothing depends on fixed numbers.
    let mut held = Vec::new();
    for _ in 0..=MAX_LISTENERS {
        held.push(listen(V4).await);
    }
    for program in &held {
        listeners
            .open(&channel, target(port(program)), vec![])
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    let entries = listeners.entries();
    assert_eq!(entries.len(), MAX_LISTENERS);
    // Compare programs, not local ports: the newest link may get the port the oldest one freed.
    let kept = |program| {
        entries
            .keys()
            .any(|(_, target)| target.port == port(program))
    };
    assert!(!kept(&held[0]));
    assert!(kept(&held[MAX_LISTENERS]));
}
