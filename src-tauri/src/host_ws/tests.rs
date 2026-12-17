use super::*;
use std::thread;

// Regression for #503: each route used to get its own OS thread and current-thread
// runtime, multiplied across five brokers. Route workers must stay tasks on the
// shared async runtime, so the thread and runtime constructors must not return.
#[test]
fn host_ws_route_workers_run_on_the_shared_async_runtime() {
    let production = include_str!("mod.rs");
    assert!(!production.contains("thread::Builder::new()"));
    assert!(!production.contains("new_current_thread"));
    assert!(production.contains("tauri::async_runtime::spawn(async move"));
}

#[test]
fn remote_admission_errors_block_only_explicit_identity_auth_or_schema() {
    for (error, expected) in [
        (json!({"error":{"code":-32004}}), ("overload", false)),
        (json!({"error":{"code":-32603}}), ("unavailable", false)),
        (
            json!({"error":{"code":-32004,"data":{"category":"overload"}}}),
            ("overload", false),
        ),
        (json!({"error":{"code":-32001}}), ("authentication", true)),
        (json!({"error":{"code":-32002}}), ("identity", true)),
        (json!({"error":{"code":-32601}}), ("unsupported", true)),
        (json!({"error":{"code":-32600}}), ("schema", true)),
        (
            json!({"error":{"code":-32603,"data":{"category":"schema"}}}),
            ("schema", true),
        ),
    ] {
        assert_eq!(connection::remote_error_class(&error), expected);
    }
}

#[test]
fn transient_hello_overload_reconnects_and_queues_a_never_sent_request_once() {
    let (second_tx, second_rx) = mpsc::sync_channel(1);
    let (release_tx, release_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        let hello_request = next(&mut first).await;
        first.send(Message::Text(json!({"jsonrpc":"2.0","id":hello_request["id"],"error":{"code":-32004,"message":"busy"}}).to_string().into())).await.unwrap();
        drop(first);
        let mut second = accept(&listener).await;
        let hello_request = next(&mut second).await;
        second_tx.send(()).unwrap();
        tokio::task::spawn_blocking(move || release_rx.recv().unwrap())
            .await
            .unwrap();
        answer_hello(&mut second, &hello_request, &["projects.list"], "host.1").await;
        let request = next(&mut second).await;
        assert_eq!(request["method"], "projects.list");
        result(&mut second, &request, project_list("queued")).await;
        assert!(time::timeout(Duration::from_millis(150), second.next())
            .await
            .is_err());
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    broker.attach(&route, "window.a", Arc::new(|_| {})).unwrap();
    second_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let pending = broker
        .begin_request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("queued-once".into()),
                ..Default::default()
            },
        )
        .unwrap();
    release_tx.send(()).unwrap();
    assert_eq!(pending.wait().unwrap().result, project_list("queued"));
    drop(server);
    broker.shutdown();
}

#[test]
fn uncategorized_subscription_overload_reconnects_without_blocking_lane() {
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        hello(
            &mut first,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        let open = next(&mut first).await;
        first
            .send(Message::Text(
                json!({"jsonrpc":"2.0","id":open["id"],"error":{"code":-32004,"message":"busy"}})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        drop(first);
        let mut second = accept(&listener).await;
        hello(
            &mut second,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        ready_tx.send(()).unwrap();
        let fresh = next(&mut second).await;
        assert_eq!(fresh["method"], "subscriptions.open");
        result(
            &mut second,
            &fresh,
            json!({"subscriptionId":fresh["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        tokio::task::spawn_blocking(move || done_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let first = broker.request(
        &route,
        "window-a",
        "subscriptions.open",
        json!({"subscriptionId":"first","target":{"kind":"environment"}}),
        RequestOptions::default(),
    );
    assert!(first.is_err());
    ready_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let second = broker.request(
        &route,
        "window-a",
        "subscriptions.open",
        json!({"subscriptionId":"second","target":{"kind":"environment"}}),
        RequestOptions::default(),
    );
    assert!(second.is_ok());
    done_tx.send(()).unwrap();
    drop(server);
    broker.shutdown();
}

#[test]
fn generic_ws_cannot_bypass_private_native_or_raw_development_gateway_ingress() {
    let broker = HostWsBroker::default();
    let route = NativeRoute::new(
        "machine",
        "host.1",
        "http://127.0.0.1:9",
        "fake-device-token",
        "private-boundary",
    )
    .unwrap();
    for method in [
        "native.turn.begin",
        "native.services.upload.begin",
        "native.buffers.update",
        "devServers.bridgeCheck",
        "devServers.bridgeOpen",
        "devServers.bridgeRead",
        "devServers.bridgeWrite",
        "devServers.bridgeClose",
    ] {
        assert!(Contracts::get().unwrap().methods.contains_key(method));
        assert!(!HostWsBroker::supports_method(method));
        assert!(!HostWsBroker::supports_params(method, &json!({})));
        assert!(
            broker
                .begin_request(
                    &route,
                    "window",
                    method,
                    json!({}),
                    RequestOptions::default()
                )
                .err()
                .unwrap()
                .unsupported
        );
    }
    for method in [
        "workspaces.cleanup.plan",
        "workspaces.cleanup.apply",
        "workspaces.cleanup.status",
    ] {
        assert!(HostWsBroker::supports_method(method));
    }
}

#[test]
fn absolute_operation_deadline_includes_handshake_admission_without_dispatch() {
    Contracts::get().unwrap();
    let (release_tx, release_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        tokio::task::spawn_blocking(move || release_rx.recv().unwrap())
            .await
            .unwrap();
        hello(&mut socket, &["projects.list"], "host.1").await;
        match time::timeout(Duration::from_millis(150), socket.next()).await {
            Err(_) | Ok(None) | Ok(Some(Ok(Message::Close(_)))) => {}
            Ok(Some(Err(tokio_tungstenite::tungstenite::Error::Io(error))))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::UnexpectedEof
                ) => {}
            // The expired client drops its TCP stream without a close frame;
            // Linux reports that as a reset rather than an I/O error.
            Ok(Some(Err(tokio_tungstenite::tungstenite::Error::Protocol(
                tokio_tungstenite::tungstenite::error::ProtocolError::ResetWithoutClosingHandshake,
            )))) => {}
            observed => {
                panic!("Expired operation must not dispatch a domain request: {observed:?}")
            }
        }
    });
    let broker = HostWsBroker::default();
    let started = Instant::now();
    let pending = broker
        .begin_request(
            &server.route(),
            "absolute-native",
            "projects.list",
            json!({}),
            RequestOptions {
                response_timeout: Some(Duration::from_secs(2)),
                absolute_deadline: Some(started + Duration::from_millis(150)),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    let failure = pending.wait().unwrap_err();
    assert!(!failure.uncertain && !failure.unsupported);
    assert!(started.elapsed() < Duration::from_secs(2));
    release_tx.send(()).unwrap();
    drop(server);
    broker.shutdown();
}

#[test]
fn absolute_deadline_detaches_dispatched_effect_and_status_keeps_original_identity() {
    Contracts::get().unwrap();
    let (started_tx, started_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["commands.dispatch", "commands.status"],
            "host.1",
        )
        .await;
        let command = next(&mut socket).await;
        assert_eq!(command["params"]["commandId"], "absolute-original");
        started_tx.send(()).unwrap();
        loop {
            let request = next(&mut socket).await;
            assert_ne!(request["method"], "commands.dispatch");
            if request["method"] == "commands.status" {
                assert_eq!(request["params"]["commandId"], "absolute-original");
                result(&mut socket, &request, Value::Null).await;
                break;
            }
            assert_eq!(request["method"], "requests.cancel");
            result(&mut socket, &request, Value::Null).await;
        }
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let pending = broker
        .begin_request(
            &route,
            "absolute-native",
            "commands.dispatch",
            json!({"type":"compact","commandId":"absolute-original","sessionId":"session.1"}),
            RequestOptions {
                absolute_deadline: Some(Instant::now() + Duration::from_millis(500)),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let failure = pending.wait().unwrap_err();
    assert!(failure.uncertain && !failure.unsupported);
    assert_eq!(failure.command_id.as_deref(), Some("absolute-original"));
    assert_eq!(
        broker
            .request(
                &route,
                "absolute-native",
                "commands.status",
                json!({"commandId":"absolute-original"}),
                RequestOptions::default()
            )
            .unwrap()
            .result,
        Value::Null
    );
    broker.shutdown();
}

#[test]
fn native_profile_context_is_bounded_loopback_only_and_cannot_reopen_after_shutdown() {
    use super::native_profile::NativeProfileBroker;
    let profile = NativeProfileBroker::default();
    let remote = NativeRoute::new(
        "machine",
        "environment",
        "https://example.invalid",
        "fixture-token",
        "native-selected",
    )
    .unwrap();
    assert!(profile.capture_service(remote).is_err());
    assert!(!NativeProfileBroker::supports_service_params(
        "projects.list",
        &json!({})
    ));
    assert!(!NativeProfileBroker::supports_service_params(
        "native.buffers.recovery.status",
        &json!({})
    ));
    let route = NativeRoute::new(
        "machine",
        "environment",
        "http://127.0.0.1:1",
        "fixture-token",
        "native-selected",
    )
    .unwrap();
    let callers = (0..128)
        .map(|_| profile.capture_service(route.clone()).unwrap())
        .collect::<Vec<_>>();
    assert!(profile.capture_service(route.clone()).is_err());
    drop(callers);
    let caller = profile.capture_service(route.clone()).unwrap();
    profile.shutdown();
    assert!(profile.capture_service(route).is_err());
    assert!(caller
        .begin(
            "native.services.assistant.presence.get",
            json!({}),
            RequestOptions::default()
        )
        .is_err());
}

use futures_util::{SinkExt, StreamExt};
use std::io::{Read, Write};
use std::{future::Future, sync::atomic::AtomicUsize};
use tokio::{
    net::{TcpListener, TcpStream},
    time,
};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::handshake::server::{Request as Upgrade, Response as UpgradeResponse},
};
use tokio_tungstenite::{
    tungstenite::{
        http::{header, HeaderValue},
        Message,
    },
    WebSocketStream,
};

pub(crate) struct Server {
    pub(crate) endpoint: String,
    task: Option<thread::JoinHandle<()>>,
}
impl Server {
    pub(crate) fn spawn<F, Fut>(run: F) -> Self
    where
        F: FnOnce(TcpListener) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + 'static,
    {
        Self::spawn_with_watchdog(Duration::from_secs(8), run)
    }
    /// The watchdog only turns a hung fixture into a failure. Volume-bound
    /// fixtures (tens of MiB through hundreds of round trips in a debug build)
    /// use the product's own RPC budget so slow shared CI runners do not trip it.
    pub(crate) fn spawn_with_watchdog<F, Fut>(watchdog: Duration, run: F) -> Self
    where
        F: FnOnce(TcpListener) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + 'static,
    {
        let (tx, rx) = mpsc::sync_channel(1);
        let task = thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                tx.send(format!("http://{}", listener.local_addr().unwrap()))
                    .unwrap();
                time::timeout(watchdog, run(listener))
                    .await
                    .expect("fixture server timed out");
            });
        });
        Self {
            endpoint: rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            task: Some(task),
        }
    }
    pub(crate) fn route(&self) -> NativeRoute {
        NativeRoute::new(
            "machine.1",
            "host.1",
            &self.endpoint,
            "secret-native-token",
            "principal.1",
        )
        .unwrap()
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() {
            if !thread::panicking() {
                task.join().unwrap();
            }
        }
    }
}

type ServerSocket = WebSocketStream<TcpStream>;
pub(crate) async fn accept(listener: &TcpListener) -> ServerSocket {
    try_accept(listener)
        .await
        .expect("fixture websocket handshake")
}
/// Like `accept`, but a peer that disconnects during the upgrade yields `None`.
/// Restart fixtures use it to skip a superseded broker's reconnect attempt.
// Tungstenite fixes this callback's error type to its HTTP upgrade response.
#[allow(clippy::result_large_err)]
pub(crate) async fn try_accept(listener: &TcpListener) -> Option<ServerSocket> {
    let (stream, _) = listener.accept().await.unwrap();
    accept_hdr_async(
        stream,
        |request: &Upgrade, mut response: UpgradeResponse| {
            assert_eq!(request.uri().path(), "/ws");
            assert_eq!(
                request.headers()[header::AUTHORIZATION],
                "Bearer secret-native-token"
            );
            assert_eq!(
                request.headers()[header::SEC_WEBSOCKET_PROTOCOL],
                "bycoda.rpc.v2"
            );
            response.headers_mut().insert(
                header::SEC_WEBSOCKET_PROTOCOL,
                HeaderValue::from_static("bycoda.rpc.v2"),
            );
            Ok(response)
        },
    )
    .await
    .ok()
}

pub(crate) async fn next(socket: &mut ServerSocket) -> Value {
    loop {
        match socket.next().await.unwrap().unwrap() {
            Message::Text(text) => return serde_json::from_str(&text).unwrap(),
            Message::Ping(data) => socket.send(Message::Pong(data)).await.unwrap(),
            Message::Pong(_) => {}
            message => panic!("unexpected fixture message {message:?}"),
        }
    }
}
pub(crate) async fn result(socket: &mut ServerSocket, request: &Value, result: Value) {
    socket
        .send(Message::Text(
            json!({"jsonrpc":"2.0", "id":request["id"], "result":result})
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
}
pub(crate) async fn hello(socket: &mut ServerSocket, methods: &[&str], environment: &str) {
    let request = next(socket).await;
    answer_hello(socket, &request, methods, environment).await;
}
async fn answer_hello(
    socket: &mut ServerSocket,
    request: &Value,
    methods: &[&str],
    environment: &str,
) {
    let contracts = Contracts::get().unwrap();
    let mut capabilities = std::collections::BTreeSet::from(["transport.ws.read.v2".to_owned()]);
    for method in methods {
        if let Some(capability) = contracts
            .methods
            .get(*method)
            .and_then(|method| method.required_capability.as_ref())
        {
            capabilities.insert(capability.clone());
        }
    }
    answer_hello_capabilities(
        socket,
        request,
        methods,
        environment,
        capabilities.into_iter().collect(),
    )
    .await;
}
async fn hello_capabilities(
    socket: &mut ServerSocket,
    methods: &[&str],
    environment: &str,
    capabilities: Vec<String>,
) {
    let request = next(socket).await;
    answer_hello_capabilities(socket, &request, methods, environment, capabilities).await;
}
async fn answer_hello_capabilities(
    socket: &mut ServerSocket,
    request: &Value,
    methods: &[&str],
    environment: &str,
    capabilities: Vec<String>,
) {
    assert_eq!(request["method"], "connection.hello");
    assert_eq!(request["params"]["environmentId"], "host.1");
    result(
        socket,
        request,
        json!({"environmentId":environment, "wireVersion":2,"schemaVersion":1,
        "connectionId":"connection.fixture", "capabilities":capabilities, "methods":methods}),
    )
    .await;
}
fn short(id: &str) -> RequestOptions {
    RequestOptions {
        request_id: Some(id.into()),
        response_timeout: Some(Duration::from_millis(100)),
        ..Default::default()
    }
}

fn project_list(id: &str) -> Value {
    json!([{"id":id,"cwd":"/fixture","name":"fixture"}])
}

#[test]
fn epic_alias_emits_one_canonical_wire_frame_with_original_request_identity() {
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["epics.finalReview.recheck"], "host.1").await;
        let request = next(&mut socket).await;
        assert_eq!(request["method"], "epics.finalReview.recheck");
        // Physical IDs are fresh per attempt so a late reply cannot hit a reused caller ID.
        assert!(request["id"].as_str().is_some());
        assert_ne!(request["id"], "original.epic.request");
        assert_eq!(
            request["params"],
            json!({"epicId":"epic.1","expectedUpdatedAt":1})
        );
        result(&mut socket, &request, json!({"id":"epic.1","title":"Fixture","prompt":"Review",
            "projectIds":["project.1"],"leadProjectId":"project.1","harness":"codex","model":"model.1",
            "modelSettings":{},"runtimeMode":"supervised","maxRunMinutes":10,"verifyDefaults":{"review":true},
            "approvePlan":false,"status":"blocked","taskIds":[],"createdAt":1,"updatedAt":1})).await;
        assert!(time::timeout(Duration::from_millis(150), socket.next())
            .await
            .is_err());
        done_tx.send(()).unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let params = json!({"epicId":"epic.1","expectedUpdatedAt":1});
    for unknown in [
        "epics.final--review.recheck",
        "epics.finalReview.unknown",
        "constructor",
    ] {
        assert!(!HostWsBroker::supports_method(unknown));
        assert!(!HostWsBroker::supports_params(unknown, &params));
        let failure = broker
            .request(
                &route,
                "window.alias",
                unknown,
                params.clone(),
                RequestOptions::default(),
            )
            .unwrap_err();
        assert!(failure.unsupported);
        assert!(!failure.uncertain);
    }
    assert!(HostWsBroker::supports_method("epics.final-review.recheck"));
    assert!(HostWsBroker::supports_params(
        "epics.final-review.recheck",
        &params
    ));
    assert!(HostWsBroker::method_has_effect(
        "epics.final-review.recheck"
    ));
    let pending = broker
        .begin_request(
            &route,
            "window.alias",
            "epics.final-review.recheck",
            params,
            RequestOptions {
                request_id: Some("original.epic.request".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(pending.id, "original.epic.request");
    let reply = pending.wait().unwrap();
    assert_eq!(reply.result["id"], "epic.1");
    done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.shutdown();
}

#[test]
fn negotiated_method_inventory_cannot_bypass_its_required_capability() {
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello_capabilities(
            &mut socket,
            &["sessions.list"],
            "host.1",
            vec!["transport.ws.read.v2".into()],
        )
        .await;
        assert!(time::timeout(Duration::from_millis(150), socket.next())
            .await
            .is_err());
        done_tx.send(()).unwrap();
    });
    let broker = HostWsBroker::default();
    let failure = broker
        .request(
            &server.route(),
            "window-a",
            "sessions.list",
            json!({"projectId":"p"}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert!(failure.unsupported);
    assert!(!failure.uncertain);
    done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.shutdown();
}

#[test]
fn a_family_only_host_negotiates_without_a_generic_read_capability() {
    for (capability, method, params, expected) in [
        (
            "transport.ws.sessions.v2",
            "sessions.list",
            json!({"projectId":"project.1"}),
            json!([]),
        ),
        (
            "transport.ws.stewards.v2",
            "stewards.list",
            json!({}),
            json!([]),
        ),
        (
            "transport.ws.crews.v2",
            "crews.list",
            json!({"projectId":"project.1"}),
            json!({"agents":[],"definitions":[],"runs":[]}),
        ),
    ] {
        assert!(HostWsBroker::supports_ws_capability(capability));
        assert!(HostWsBroker::supports_params(method, &params));
        let server_result = expected.clone();
        let server = Server::spawn(move |listener| async move {
            let mut socket = accept(&listener).await;
            hello_capabilities(&mut socket, &[method], "host.1", vec![capability.into()]).await;
            let request = next(&mut socket).await;
            assert_eq!(request["method"], method);
            result(&mut socket, &request, server_result).await;
        });
        let broker = HostWsBroker::default();
        let reply = broker
            .request(
                &server.route(),
                "window.subset",
                method,
                params,
                RequestOptions::default(),
            )
            .unwrap();
        assert_eq!(reply.result, expected);
        broker.shutdown();
    }
}

fn union_snapshot(receiver: &mpsc::Receiver<NativeEvent>, logical: &str, sequence: u64) -> Value {
    loop {
        if let NativeEvent::Subscription { event, .. } =
            receiver.recv_timeout(Duration::from_secs(2)).unwrap()
        {
            assert_eq!(event["params"]["subscriptionId"], logical);
            if event["params"]["kind"] == "snapshot"
                && event["params"]["cursor"]["sequence"] == sequence
            {
                return event;
            }
        }
    }
}

/// Collects this logical subscription's events until `kind` at `sequence`.
/// A restart or resync on the way is a failure: a running registration must
/// keep delivering through a late join.
fn union_events_until(
    receiver: &mpsc::Receiver<NativeEvent>,
    logical: &str,
    kind: &str,
    sequence: u64,
) -> Vec<(String, u64)> {
    let mut seen = Vec::new();
    loop {
        if let NativeEvent::Subscription { event, .. } =
            receiver.recv_timeout(Duration::from_secs(2)).unwrap()
        {
            assert_eq!(event["params"]["subscriptionId"], logical);
            let event_kind = event["params"]["kind"].as_str().unwrap().to_owned();
            assert_ne!(
                event_kind, "resync-required",
                "running registration restarted"
            );
            assert_ne!(event_kind, "closed", "running registration closed");
            let event_sequence = event["params"]["cursor"]["sequence"].as_u64().unwrap();
            seen.push((event_kind.clone(), event_sequence));
            if event_kind == kind && event_sequence == sequence {
                return seen;
            }
        }
    }
}

async fn union_event(socket: &mut ServerSocket, open: &Value, kind: &str, sequence: u64) {
    socket
        .send(Message::Text(
            json!({"jsonrpc":"2.0","method":"subscription.event","params":{
                "subscriptionId":open["params"]["subscriptionId"],"streamId":"host-stream",
                "cursor":{"epoch":"union-epoch","sequence":sequence},"kind":kind,
                "data":{"version":sequence}}})
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
}

#[test]
fn shared_host_demand_waits_for_both_windows_and_releases_only_the_last_owner() {
    let (ack_tx, ack_rx) = mpsc::sync_channel(1);
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &[
                "subscriptions.open",
                "subscriptions.ack",
                "subscriptions.close",
                "connection.probe",
            ],
            "host.1",
        )
        .await;
        let initial = next(&mut socket).await;
        assert_eq!(initial["method"], "subscriptions.open");
        result(
            &mut socket,
            &initial,
            json!({"subscriptionId":initial["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        union_event(&mut socket, &initial, "snapshot", 1).await;
        // Late B joins the running registration: it gets a sidecar open on the
        // same Host stream, and A's wire is never closed or reopened.
        let sidecar = next(&mut socket).await;
        assert_eq!(sidecar["method"], "subscriptions.open");
        assert_ne!(
            sidecar["params"]["subscriptionId"],
            initial["params"]["subscriptionId"]
        );
        assert_eq!(sidecar["params"]["target"], initial["params"]["target"]);
        assert!(sidecar["params"].get("cursor").is_none());
        result(
            &mut socket,
            &sidecar,
            json!({"subscriptionId":sidecar["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        union_event(&mut socket, &sidecar, "snapshot", 2).await;
        let mut acked_sidecar = false;
        let mut closed = Vec::new();
        while closed.len() < 2 {
            let message = next(&mut socket).await;
            match message["method"].as_str().unwrap() {
                "connection.probe" => {
                    result(
                        &mut socket,
                        &message,
                        json!({"environmentId":"host.1","connectionId":"union-connection"}),
                    )
                    .await
                }
                "subscriptions.ack" => {
                    result(&mut socket, &message, json!({"accepted":true})).await;
                    if message["params"]["subscriptionId"] == sidecar["params"]["subscriptionId"]
                        && message["params"]["cursor"]["sequence"] == 2
                        && !acked_sidecar
                    {
                        acked_sidecar = true;
                        ack_tx.send(()).unwrap();
                    }
                }
                "subscriptions.close" => {
                    result(&mut socket, &message, json!({"accepted":true})).await;
                    closed.push(message["params"]["subscriptionId"].clone());
                }
                other => panic!("unexpected fixture request {other}"),
            }
        }
        assert!(closed.contains(&initial["params"]["subscriptionId"]));
        assert!(closed.contains(&sidecar["params"]["subscriptionId"]));
        done_tx.send(()).unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (a_tx, a_rx) = mpsc::channel();
    let (b_tx, b_rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window-a",
            Arc::new(move |event| {
                let _ = a_tx.send(event);
            }),
        )
        .unwrap();
    broker
        .attach(
            &route,
            "window-b",
            Arc::new(move |event| {
                let _ = b_tx.send(event);
            }),
        )
        .unwrap();
    let first = broker
        .request(
            &route,
            "window-a",
            "subscriptions.open",
            json!({"subscriptionId":"logical-a","target":{"kind":"session","sessionId":"session"}}),
            RequestOptions::default(),
        )
        .unwrap();
    union_snapshot(&a_rx, "logical-a", 1);
    let second = broker
        .request(
            &route,
            "window-b",
            "subscriptions.open",
            json!({"subscriptionId":"logical-b","target":{"kind":"session","sessionId":"session"}}),
            RequestOptions::default(),
        )
        .unwrap();
    let b_snapshot = union_snapshot(&b_rx, "logical-b", 2);
    assert_eq!(first.result["streamId"], second.result["streamId"]);
    assert_eq!(b_snapshot["params"]["streamId"], second.result["streamId"]);
    broker
        .request(
            &route,
            "window-a",
            "subscriptions.ack",
            json!({"subscriptionId":"logical-a","cursor":{"epoch":"union-epoch","sequence":1}}),
            RequestOptions::default(),
        )
        .unwrap();
    broker
        .request(
            &route,
            "window-b",
            "subscriptions.ack",
            json!({"subscriptionId":"logical-b","cursor":{"epoch":"union-epoch","sequence":2}}),
            RequestOptions::default(),
        )
        .unwrap();
    ack_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker
        .request(
            &route,
            "window-b",
            "connection.probe",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    // A leaves first: its own registration closes, and B keeps its sidecar.
    broker.detach("window-a");
    broker
        .request(
            &route,
            "window-b",
            "subscriptions.close",
            json!({"subscriptionId":"logical-b"}),
            RequestOptions::default(),
        )
        .unwrap();
    done_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    drop(server);
    broker.shutdown();
}

#[test]
fn single_committed_consumer_resumes_replay_after_reconnect() {
    let issuer = Arc::new(crate::control::receipts::WindowIssuer::default());
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        hello(
            &mut first,
            &["subscriptions.open", "subscriptions.ack"],
            "host.1",
        )
        .await;
        let open = next(&mut first).await;
        assert!(open["params"].get("cursor").is_none());
        result(
            &mut first,
            &open,
            json!({"subscriptionId":open["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        first.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
            "subscriptionId":open["params"]["subscriptionId"],"streamId":"host-stream","cursor":{"epoch":"epoch.1","sequence":1},"kind":"snapshot","data":{"version":1}}}).to_string().into())).await.unwrap();
        let ack = next(&mut first).await;
        assert_eq!(ack["method"], "subscriptions.ack");
        result(&mut first, &ack, json!({"accepted":true})).await;
        drop(first);
        let mut second = accept(&listener).await;
        hello(
            &mut second,
            &["subscriptions.open", "subscriptions.ack"],
            "host.1",
        )
        .await;
        ready_tx.send(()).unwrap();
        let resumed = next(&mut second).await;
        assert_eq!(
            resumed["params"]["cursor"],
            json!({"epoch":"epoch.1","sequence":1})
        );
        result(
            &mut second,
            &resumed,
            json!({"subscriptionId":resumed["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        second.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
            "subscriptionId":resumed["params"]["subscriptionId"],"streamId":"host-stream","cursor":{"epoch":"epoch.1","sequence":2},"kind":"delta","data":{"version":2}}}).to_string().into())).await.unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (tx, rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window-a",
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .unwrap();
    broker
        .request(
            &route,
            "window-a",
            "subscriptions.open",
            json!({"subscriptionId":"logical-a","target":{"kind":"session","sessionId":"session"}}),
            RequestOptions {
                issuer: Some(issuer.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    union_snapshot(&rx, "logical-a", 1);
    broker
        .request(
            &route,
            "window-a",
            "subscriptions.ack",
            json!({"subscriptionId":"logical-a","cursor":{"epoch":"epoch.1","sequence":1}}),
            RequestOptions {
                issuer: Some(issuer.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    ready_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    broker.request(&route, "window-a", "subscriptions.open", json!({"subscriptionId":"logical-a","target":{"kind":"session","sessionId":"session"},"cursor":{"epoch":"epoch.1","sequence":1}}), RequestOptions { issuer: Some(issuer), ..Default::default() }).unwrap();
    loop {
        if let NativeEvent::Subscription { event, .. } =
            rx.recv_timeout(Duration::from_secs(3)).unwrap()
        {
            if event["params"]["kind"] == "delta" {
                assert_eq!(event["params"]["cursor"]["sequence"], 2);
                break;
            }
        }
    }
    drop(server);
    broker.shutdown();
}

#[test]
fn late_window_join_keeps_the_running_registration_without_duplicate_delivery() {
    let (finish_tx, finish_rx) = mpsc::sync_channel::<()>(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &[
                "subscriptions.open",
                "subscriptions.close",
                "subscriptions.ack",
            ],
            "host.1",
        )
        .await;
        let running = next(&mut socket).await;
        assert_eq!(running["method"], "subscriptions.open");
        result(
            &mut socket,
            &running,
            json!({"subscriptionId":running["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        union_event(&mut socket, &running, "snapshot", 1).await;
        // Deltas wait for the member's baseline ack, so the union acks first.
        let ack = next(&mut socket).await;
        assert_eq!(ack["method"], "subscriptions.ack");
        assert_eq!(ack["params"]["cursor"]["sequence"], 1);
        result(&mut socket, &ack, json!({"accepted":true})).await;
        union_event(&mut socket, &running, "delta", 2).await;
        let joined = next(&mut socket).await;
        assert_eq!(joined["method"], "subscriptions.open");
        assert_ne!(
            joined["params"]["subscriptionId"],
            running["params"]["subscriptionId"]
        );
        assert!(joined["params"].get("cursor").is_none());
        result(
            &mut socket,
            &joined,
            json!({"subscriptionId":joined["params"]["subscriptionId"],"streamId":"host-stream"}),
        )
        .await;
        // The newcomer gets its own baseline; the running wire just continues.
        union_event(&mut socket, &joined, "snapshot", 2).await;
        union_event(&mut socket, &running, "delta", 3).await;
        tokio::task::spawn_blocking(move || finish_rx.recv().unwrap())
            .await
            .unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (a_tx, a_rx) = mpsc::channel();
    let (b_tx, b_rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window-a",
            Arc::new(move |event| {
                let _ = a_tx.send(event);
            }),
        )
        .unwrap();
    broker
        .attach(
            &route,
            "window-b",
            Arc::new(move |event| {
                let _ = b_tx.send(event);
            }),
        )
        .unwrap();
    let target = json!({"kind":"session","sessionId":"session"});
    broker
        .request(
            &route,
            "window-a",
            "subscriptions.open",
            json!({"subscriptionId":"a","target":target}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(
        union_events_until(&a_rx, "a", "snapshot", 1),
        vec![("snapshot".to_owned(), 1)]
    );
    broker
        .request(
            &route,
            "window-a",
            "subscriptions.ack",
            json!({"subscriptionId":"a","cursor":{"epoch":"union-epoch","sequence":1}}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(
        union_events_until(&a_rx, "a", "delta", 2),
        vec![("delta".to_owned(), 2)]
    );
    broker
        .request(
            &route,
            "window-b",
            "subscriptions.open",
            json!({"subscriptionId":"b","target":target}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(
        union_events_until(&b_rx, "b", "snapshot", 2),
        vec![("snapshot".to_owned(), 2)]
    );
    assert_eq!(
        union_events_until(&a_rx, "a", "delta", 3),
        vec![("delta".to_owned(), 3)]
    );
    finish_tx.send(()).unwrap();
    broker.shutdown();
}

#[test]
fn route_requires_native_tls_and_keeps_secrets_out_of_errors() {
    for endpoint in [
        "http://192.168.1.20:4000",
        "ws://example.org",
        "https://user:password@example.org",
        "https://example.org?token=private",
        "https://example.org/rpc",
    ] {
        let error = NativeRoute::new("m", "e", endpoint, "secret-native-token", "p")
            .err()
            .unwrap();
        assert!(!error.to_string().contains(endpoint));
        assert!(!error.to_string().contains("secret-native-token"));
    }
    for endpoint in [
        "http://127.0.0.1:4000",
        "ws://[::1]:4000",
        "https://example.org",
        "wss://example.org/ws",
    ] {
        assert!(NativeRoute::new("m", "e", endpoint, "token", "p").is_ok());
    }
}

#[test]
fn legacy_parameter_compatibility_is_decided_before_opening_a_socket() {
    let canonical = json!({"type":"compact","commandId":"command.1","sessionId":"session.1"});
    assert!(HostWsBroker::supports_params(
        "commands.dispatch",
        &canonical
    ));
    let mut legacy = canonical;
    legacy["projectId"] = json!("legacy.extra");
    assert!(!HostWsBroker::supports_params("commands.dispatch", &legacy));
    assert!(!HostWsBroker::supports_params(
        "unregistered.method",
        &json!({})
    ));
}

#[test]
fn legacy_frame_preflight_counts_large_valid_cas_utf8_and_json_escaping() {
    let contracts = Contracts::get().unwrap();
    for content in [
        "a".repeat(600 * 1024),
        "🧠".repeat(150 * 1024),
        "\n\\\"".repeat(100 * 1024),
    ] {
        // Each text fits the existing filesystem owner's unchanged 1 MiB
        // limit. The pair/escaping can still exceed one WS frame.
        assert!(content.len() <= 1024 * 1024);
        assert!(!content.contains('\0'));
        let params = json!({
            "projectId":"project.1", "path":"file.txt",
            "expected":content, "content":content,
        });
        assert!(contracts.methods["files.write"].params.is_valid(&params));
        assert!(!HostWsBroker::supports_params("files.write", &params));
    }
    assert!(HostWsBroker::supports_params(
        "files.write",
        &json!({
            "projectId":"project.1", "path":"file.txt", "expected":"é\n\\\"", "content":"小さな変更",
        })
    ));
}

#[test]
fn compatibility_budget_reserves_the_complete_largest_canonical_request_id() {
    let contracts = Contracts::get().unwrap();
    let limit = contracts.limit("maxMessageBytes");
    let id = "i".repeat(MAX_REQUEST_ID_BYTES);
    let mut params =
        json!({"projectId":"project.1", "path":"file.txt", "expected":"", "content":""});
    let mut envelope = json!({"jsonrpc":"2.0", "id":id, "method":"files.write", "params":params});
    assert!(contracts.request_valid(&envelope));
    envelope["id"] = json!("i".repeat(MAX_REQUEST_ID_BYTES + 1));
    assert!(!contracts.request_valid(&envelope));
    envelope["id"] = json!("é".repeat(MAX_REQUEST_ID_BYTES));
    assert!(!contracts.request_valid(&envelope));
    let overhead = request_message_bytes("files.write", &id, &params, limit).unwrap();
    params["content"] = json!("a".repeat(limit - overhead));
    assert_eq!(
        request_message_bytes("files.write", &id, &params, limit),
        Some(limit)
    );
    // Independent serde_json serialization confirms the whole wire frame,
    // rather than relying on the counter to verify its own overhead.
    assert_eq!(
        serde_json::to_vec(&json!({"jsonrpc":"2.0", "id":id,
        "method":"files.write", "params":params}))
        .unwrap()
        .len(),
        limit
    );
    assert!(HostWsBroker::supports_params("files.write", &params));
    params["content"] = json!("a".repeat(limit - overhead + 1));
    assert!(!HostWsBroker::supports_params("files.write", &params));
    // The compatibility decision deliberately leaves room beyond a default
    // UUID. The strict typed call still uses its own exact ID/budget.
    assert!(request_message_bytes("files.write", "uuid-sized", &params, limit).is_some());
}

#[test]
fn compatibility_aliases_use_the_canonical_wire_envelope_budget() {
    let limit = Contracts::get().unwrap().limit("maxMessageBytes");
    let id = "i".repeat(MAX_REQUEST_ID_BYTES);
    let mut params = json!({"epicId":"", "expectedUpdatedAt":1});
    let overhead = request_message_bytes("epics.finalReview.recheck", &id, &params, limit).unwrap();
    params["epicId"] = json!("a".repeat(limit - overhead));
    assert!(HostWsBroker::supports_params(
        "epics.finalReview.recheck",
        &params
    ));
    assert!(HostWsBroker::supports_params(
        "epics.final-review.recheck",
        &params
    ));
    params["epicId"] = json!("a".repeat(limit - overhead + 1));
    assert!(!HostWsBroker::supports_params(
        "epics.finalReview.recheck",
        &params
    ));
    assert!(!HostWsBroker::supports_params(
        "epics.final-review.recheck",
        &params
    ));
}

#[test]
fn oversized_compatibility_and_strict_requests_open_no_native_socket() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let route = NativeRoute::new(
        "machine.1",
        "host.1",
        &format!("http://{}", listener.local_addr().unwrap()),
        "native-secret",
        "principal.1",
    )
    .unwrap();
    let broker = HostWsBroker::default();
    let params = json!({"projectId":"project.1", "path":"file.txt", "expected":"a".repeat(600 * 1024), "content":"b".repeat(600 * 1024)});
    assert!(!HostWsBroker::supports_params("files.write", &params));
    assert!(broker.connections.lock().unwrap().is_empty());
    let failure = broker
        .begin_request(
            &route,
            "window.1",
            "files.write",
            params,
            RequestOptions::default(),
        )
        .err()
        .unwrap();
    assert_eq!(failure.code, "RPC_WS_OVERLOAD");
    assert!(!failure.uncertain);
    assert!(!failure.unsupported);
    assert!(broker.connections.lock().unwrap().is_empty());
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn one_native_pipe_multiplexes_two_windows_and_out_of_order_replies() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let first = next(&mut socket).await;
        let second = next(&mut socket).await;
        result(
            &mut socket,
            &second,
            project_list(second["id"].as_str().unwrap()),
        )
        .await;
        result(
            &mut socket,
            &first,
            project_list(first["id"].as_str().unwrap()),
        )
        .await;
        assert!(time::timeout(Duration::from_millis(150), listener.accept())
            .await
            .is_err());
    });
    let broker = Arc::new(HostWsBroker::default());
    let route = server.route();
    let a = {
        let broker = broker.clone();
        let route = route.clone();
        thread::spawn(move || {
            broker
                .request(
                    &route,
                    "window.a",
                    "projects.list",
                    json!({}),
                    RequestOptions {
                        request_id: Some("request.a".into()),
                        ..Default::default()
                    },
                )
                .unwrap()
        })
    };
    let b = broker
        .request(
            &route,
            "window.b",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("request.b".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let a = a.join().unwrap();
    assert_eq!(a.generation, b.generation);
    assert_ne!(a.result[0]["id"], b.result[0]["id"]);
    broker.shutdown();
}

#[test]
fn attaching_another_window_replays_current_native_ready_state() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let request = next(&mut socket).await;
        result(&mut socket, &request, json!([])).await;
        while let Some(Ok(message)) = socket.next().await {
            if matches!(message, Message::Close(_)) {
                break;
            }
        }
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let reply = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    let (tx, rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window.b",
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .unwrap();
    match rx.recv_timeout(Duration::from_secs(1)).unwrap() {
        NativeEvent::State {
            environment_id,
            generation,
            phase,
            category,
        } => {
            assert_eq!(environment_id, "host.1");
            assert_eq!(generation, reply.generation);
            assert_eq!(phase, "ready");
            assert!(category.is_none());
        }
        _ => panic!("expected cached native state"),
    }
    broker.shutdown();
}

#[test]
fn healthy_socket_does_not_hide_stuck_rpc_and_late_reply_is_ignored() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list", "requests.cancel"], "host.1").await;
        let stuck = next(&mut socket).await;
        let cancel = next(&mut socket).await;
        assert_eq!(cancel["method"], "requests.cancel");
        assert_eq!(cancel["params"]["requestId"], stuck["id"]);
        result(&mut socket, &stuck, project_list("late")).await;
        let fresh = next(&mut socket).await;
        result(&mut socket, &fresh, project_list("fresh")).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let start = Instant::now();
    let failure = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            short("stuck.1"),
        )
        .unwrap_err();
    assert_eq!(failure.code, "RPC_WS_DEADLINE");
    assert_eq!(failure.message, "Host request deadline elapsed");
    assert!(!failure.uncertain);
    assert!(start.elapsed() < Duration::from_secs(2));
    let reply = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(reply.result, project_list("fresh"));
    assert_eq!(Some(reply.generation), failure.generation);
    broker.shutdown();
}

#[test]
fn in_flight_detach_and_cancel_report_distinct_codes_from_deadline() {
    let (seen_tx, seen_rx) = std::sync::mpsc::channel::<String>();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list", "requests.cancel"], "host.1").await;
        for _ in 0..2 {
            let req = next(&mut socket).await;
            let _ = seen_tx.send(req["id"].as_str().unwrap_or_default().to_owned());
            let _cancel = next(&mut socket).await;
        }
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    broker
        .attach(&route, "window.cancel", Arc::new(|_| {}))
        .unwrap();

    let detached_pending = broker
        .begin_request(
            &route,
            "window.detach",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("req-detach".into()),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    let _ = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.detach("window.detach");
    let detached = detached_pending.wait().unwrap_err();
    assert_eq!(detached.code, "RPC_WS_DETACHED");
    assert_eq!(
        detached.message,
        "Native consumer detached before host replied"
    );

    let cancelled_pending = broker
        .begin_request(
            &route,
            "window.cancel",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("req-cancel".into()),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    let _ = seen_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.cancel_request(&route, "window.cancel", "req-cancel");
    let cancelled = cancelled_pending.wait().unwrap_err();
    assert_eq!(cancelled.code, "RPC_WS_CANCELLED");
    assert_eq!(
        cancelled.message,
        "Host request was cancelled while awaiting reply"
    );

    broker.shutdown();
}

#[test]
fn hello_identity_mismatch_blocks_reconnect_and_dispatch() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "different.host").await;
        assert!(time::timeout(Duration::from_millis(300), listener.accept())
            .await
            .is_err());
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let first = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(first.code, "RPC_WS_BLOCKED");
    assert!(!first.uncertain && !first.unsupported);
    let second = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(first.generation, second.generation);
    broker.shutdown();
}

#[test]
fn explicit_retry_reopens_only_the_blocked_machine_without_replaying_requests() {
    let server = Server::spawn(|listener| async move {
        let mut stale = accept(&listener).await;
        hello(&mut stale, &["projects.list"], "different.host").await;
        drop(stale);
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        for expected_id in ["recovered.read", "healthy.read"] {
            let request = next(&mut socket).await;
            // The broker deliberately uses private wire IDs. Distinct results
            // prove that only these new callers, in order, reached the Host.
            assert_eq!(request["method"], "projects.list");
            result(&mut socket, &request, project_list(expected_id)).await;
        }
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (tx, rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window.a",
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .unwrap();
    let first = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("blocked.read".into()),
                ..RequestOptions::default()
            },
        )
        .unwrap_err();
    assert_eq!(first.code, "RPC_WS_BLOCKED");
    loop {
        if matches!(rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            NativeEvent::State { phase, .. } if phase == "blocked")
        {
            break;
        }
    }
    broker.retry_blocked_machine("another.machine");
    let still_blocked = broker
        .request(
            &route,
            "window.b",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(still_blocked.code, "RPC_WS_BLOCKED");
    assert_eq!(still_blocked.generation, first.generation);
    broker.retry_blocked_machine("machine.1");
    let recovered = broker
        .request(
            &route,
            "window.b",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("recovered.read".into()),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    assert_ne!(Some(recovered.generation), first.generation);
    assert_eq!(recovered.result, project_list("recovered.read"));
    broker.retry_blocked_machine("machine.1");
    let healthy = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("healthy.read".into()),
                ..RequestOptions::default()
            },
        )
        .unwrap();
    assert_eq!(healthy.generation, recovered.generation);
    assert_eq!(healthy.result, project_list("healthy.read"));
    broker.shutdown();
}

#[test]
fn missing_hello_capability_allows_only_predispatch_negotiation() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["environment.describe"], "host.1").await;
        assert!(time::timeout(Duration::from_millis(120), socket.next())
            .await
            .is_err());
    });
    let broker = HostWsBroker::default();
    let failure = broker
        .request(
            &server.route(),
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert!(failure.unsupported && !failure.uncertain);
    // Keep the pipe open until the fixture verifies that no request was sent.
    thread::sleep(Duration::from_millis(150));
    broker.shutdown();
}

#[test]
fn reconnect_uses_new_generation_without_replaying_old_query() {
    let (tx, rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        hello(&mut first, &["projects.list"], "host.1").await;
        let request = next(&mut first).await;
        let old_id = request["id"].clone();
        drop(first);
        let mut second = accept(&listener).await;
        hello(&mut second, &["projects.list"], "host.1").await;
        tx.send(()).unwrap();
        let request = next(&mut second).await;
        assert_ne!(request["id"], old_id);
        result(&mut second, &request, project_list("new")).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let failure = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("old.request".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert_eq!(failure.code, "RPC_WS_INTERRUPTED");
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let reply = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert!(reply.generation > failure.generation.unwrap());
    broker.shutdown();
}

#[test]
fn same_environment_different_principal_never_shares_connection() {
    let accepts = Arc::new(AtomicUsize::new(0));
    let count = accepts.clone();
    let server = Server::spawn(move |listener| async move {
        for _ in 0..2 {
            let mut socket = accept(&listener).await;
            count.fetch_add(1, Ordering::SeqCst);
            hello(&mut socket, &["projects.list"], "host.1").await;
            let request = next(&mut socket).await;
            result(&mut socket, &request, json!([])).await;
        }
    });
    let broker = HostWsBroker::default();
    let first = server.route();
    let second = NativeRoute::new(
        "machine.1",
        "host.1",
        &server.endpoint,
        "secret-native-token",
        "principal.2",
    )
    .unwrap();
    assert_ne!(first.key, second.key);
    broker
        .request(
            &first,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    broker
        .request(
            &second,
            "window.b",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(accepts.load(Ordering::SeqCst), 2);
    broker.shutdown();
}

#[test]
fn detach_cancels_pending_without_stopping_host_work() {
    let (sent, received) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list", "requests.cancel"], "host.1").await;
        let _ = next(&mut socket).await;
        sent.send(()).unwrap();
        while let Some(Ok(message)) = socket.next().await {
            if let Message::Text(text) = message {
                let value: Value = serde_json::from_str(&text).unwrap();
                assert_eq!(value["method"], "requests.cancel");
            }
        }
    });
    let broker = Arc::new(HostWsBroker::default());
    let route = server.route();
    let call = {
        let broker = broker.clone();
        thread::spawn(move || {
            broker.request(
                &route,
                "window.a",
                "projects.list",
                json!({}),
                RequestOptions::default(),
            )
        })
    };
    received.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.detach("window.a");
    let failure = call.join().unwrap().unwrap_err();
    assert!(!failure.uncertain);
    assert_eq!(broker.connections.lock().unwrap().len(), 0);
}

#[test]
fn cancelled_registration_is_closed_even_when_open_result_arrives_late() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        let open = next(&mut socket).await;
        let close = next(&mut socket).await;
        assert_eq!(close["method"], "subscriptions.close");
        result(
            &mut socket,
            &open,
            json!({"subscriptionId":open["params"]["subscriptionId"],"streamId":"stream.1"}),
        )
        .await;
        let close_again = next(&mut socket).await;
        assert_eq!(close_again["method"], "subscriptions.close");
        assert_eq!(
            close_again["params"]["subscriptionId"],
            open["params"]["subscriptionId"]
        );
    });
    let broker = HostWsBroker::default();
    let failure = broker
        .request(
            &server.route(),
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId":"subscription.1","target":{"kind":"environment"}}),
            short("open.1"),
        )
        .unwrap_err();
    assert!(!failure.uncertain);
    // Let the late registration cleanup round trip before tearing down the pipe.
    thread::sleep(Duration::from_millis(100));
    broker.shutdown();
}

#[test]
fn reused_caller_id_cannot_receive_a_late_previous_attempt() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let old = next(&mut socket).await;
        let current = next(&mut socket).await;
        assert_ne!(old["id"], current["id"]);
        result(&mut socket, &old, project_list("old")).await;
        result(&mut socket, &current, project_list("current")).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            short("same.caller.id"),
        )
        .unwrap_err();
    let reply = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions {
                request_id: Some("same.caller.id".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(reply.result, project_list("current"));
    broker.shutdown();
}

#[test]
fn lost_mutation_retains_durable_identity_and_is_never_replayed() {
    let (tx, rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut first = accept(&listener).await;
        hello(
            &mut first,
            &["commands.dispatch", "commands.status"],
            "host.1",
        )
        .await;
        let command = next(&mut first).await;
        assert_eq!(command["params"]["commandId"], "durable.command.1");
        drop(first);
        let mut second = accept(&listener).await;
        hello(
            &mut second,
            &["commands.dispatch", "commands.status"],
            "host.1",
        )
        .await;
        tx.send(()).unwrap();
        let status = next(&mut second).await;
        assert_eq!(status["method"], "commands.status");
        result(&mut second, &status, Value::Null).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let failure = broker
        .request(
            &route,
            "window.a",
            "commands.dispatch",
            json!({"type":"compact","commandId":"durable.command.1","sessionId":"session.1"}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert!(failure.uncertain && !failure.unsupported);
    assert_eq!(failure.command_id.as_deref(), Some("durable.command.1"));
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let status = broker
        .request(
            &route,
            "window.a",
            "commands.status",
            json!({"commandId":"durable.command.1"}),
            RequestOptions::default(),
        )
        .unwrap();
    assert!(status.result.is_null());
    assert!(status.generation > failure.generation.unwrap());
    broker.shutdown();
}

#[test]
fn healthy_socket_remote_deadline_preserves_unknown_mutation_delivery() {
    let server = Server::spawn(|listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["commands.dispatch", "commands.status"],
            "host.1",
        )
        .await;
        let command = next(&mut socket).await;
        socket.send(Message::Text(json!({"jsonrpc":"2.0","id":command["id"],"error":{
            "code":-32001,"message":"Host request deadline elapsed","data":{
                "category":"deadline","retryable":false,"commandId":"durable.deadline","delivery":"unknown"}}}).to_string().into())).await.unwrap();
        let status = next(&mut socket).await;
        assert_eq!(status["method"], "commands.status");
        result(&mut socket, &status, Value::Null).await;
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let error = broker
        .request(
            &route,
            "window.a",
            "commands.dispatch",
            json!({"type":"compact","commandId":"durable.deadline","sessionId":"session.1"}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(error.code, "RPC_WS_REMOTE");
    assert!(error.uncertain);
    assert_eq!(error.command_id.as_deref(), Some("durable.deadline"));
    let reply = broker
        .request(
            &route,
            "window.a",
            "commands.status",
            json!({"commandId":"durable.deadline"}),
            RequestOptions::default(),
        )
        .unwrap();
    assert_eq!(error.generation, Some(reply.generation));
    broker.shutdown();
}

#[test]
fn query_flood_preserves_reserved_command_status_capacity() {
    let contracts = Contracts::get().unwrap();
    let normal_limit = contracts.limit("maxPendingRpc");
    let (tx, rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list", "commands.status"], "host.1").await;
        for _ in 0..normal_limit {
            assert_eq!(next(&mut socket).await["method"], "projects.list");
        }
        tx.send(()).unwrap();
        let status = next(&mut socket).await;
        assert_eq!(status["method"], "commands.status");
        result(&mut socket, &status, Value::Null).await;
        while let Some(Ok(message)) = socket.next().await {
            if matches!(message, Message::Close(_)) {
                break;
            }
        }
    });
    let broker = Arc::new(HostWsBroker::default());
    let route = server.route();
    let calls: Vec<_> = (0..normal_limit)
        .map(|_| {
            let broker = broker.clone();
            let route = route.clone();
            thread::spawn(move || {
                broker.request(
                    &route,
                    "window.a",
                    "projects.list",
                    json!({}),
                    RequestOptions::default(),
                )
            })
        })
        .collect();
    rx.recv_timeout(Duration::from_secs(3)).unwrap();
    let error = broker
        .request(
            &route,
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap_err();
    assert_eq!(error.code, "RPC_WS_OVERLOAD");
    assert!(!error.uncertain);
    broker
        .request(
            &route,
            "window.a",
            "commands.status",
            json!({"commandId":"command.1"}),
            RequestOptions::default(),
        )
        .unwrap();
    broker.detach("window.a");
    for call in calls {
        assert!(call.join().unwrap().is_err());
    }
}

#[test]
fn early_stream_snapshot_is_delivered_after_registration_without_implicit_ack() {
    let (done_tx, done_rx) = mpsc::sync_channel(1);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["subscriptions.open", "subscriptions.ack"],
            "host.1",
        )
        .await;
        let open = next(&mut socket).await;
        let event = json!({"jsonrpc":"2.0","method":"subscription.event","params":{
            "subscriptionId":open["params"]["subscriptionId"],"streamId":"stream.early","cursor":{"epoch":"epoch.1","sequence":0},"kind":"snapshot","data":{"items":[]}}});
        socket
            .send(Message::Text(event.to_string().into()))
            .await
            .unwrap();
        result(
            &mut socket,
            &open,
            json!({"subscriptionId":open["params"]["subscriptionId"],"streamId":"stream.early"}),
        )
        .await;
        assert!(time::timeout(Duration::from_millis(150), socket.next())
            .await
            .is_err());
        done_tx.send(()).unwrap();
    });
    let broker = HostWsBroker::default();
    let route = server.route();
    let (tx, rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window.a",
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .unwrap();
    broker
        .request(
            &route,
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId":"sub.early","target":{"kind":"environment"}}),
            RequestOptions::default(),
        )
        .unwrap();
    loop {
        if let NativeEvent::Subscription { event, .. } =
            rx.recv_timeout(Duration::from_secs(2)).unwrap()
        {
            assert_eq!(event["params"]["cursor"]["sequence"], 0);
            assert_eq!(event["params"]["subscriptionId"], "sub.early");
            break;
        }
    }
    done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    broker.shutdown();
}

pub(crate) static BULK_TEST: Mutex<()> = Mutex::new(());

pub(crate) fn bulk_in_flight() -> (usize, usize) {
    bulk::in_flight()
}

pub(crate) fn descriptor(bytes: &[u8]) -> Value {
    let expires = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 60_000;
    json!({"kind":"bulk","transferId":"transfer.fixture","environmentId":"host.1",
        "totalBytes":bytes.len(),"chunkBytes":65536,"sha256":format!("{:x}",Sha256::digest(bytes)),"expiresAt":expires})
}
/// Parses `GET /ws-bulk/transfer.fixture?offset=N[&span=M] HTTP/1.1` into its offset and span.
fn bulk_request_target(headers: &str) -> (usize, Option<usize>) {
    let line = headers.lines().next().unwrap();
    let query = line
        .strip_prefix("GET /ws-bulk/transfer.fixture?")
        .and_then(|rest| rest.strip_suffix(" HTTP/1.1"))
        .unwrap_or_else(|| panic!("unexpected bulk request: {line}"));
    let mut offset = None;
    let mut span = None;
    for pair in query.split('&') {
        match pair.split_once('=') {
            Some(("offset", value)) => offset = Some(value.parse().unwrap()),
            Some(("span", value)) => span = Some(value.parse().unwrap()),
            _ => panic!("unexpected bulk query: {line}"),
        }
    }
    (offset.unwrap(), span)
}

/// Serves bulk requests, like a Host that honors spans, until `data` has been delivered once.
/// The order and size of the requests are the client's; `served` counts bytes already sent.
pub(crate) async fn serve_bulk(listener: &TcpListener, data: &Arc<Vec<u8>>, mut served: usize) {
    while served < data.len() {
        let (stream, _) = listener.accept().await.unwrap();
        let data = data.clone();
        served += tokio::task::spawn_blocking(move || {
            http_chunk(stream.into_std().unwrap(), &data, None, None)
        })
        .await
        .unwrap();
    }
}

/// Serves one request like a Host that honors spans; returns the bytes delivered.
pub(crate) fn http_chunk(
    mut stream: std::net::TcpStream,
    bytes: &[u8],
    started: Option<mpsc::SyncSender<()>>,
    gate: Option<mpsc::Receiver<()>>,
) -> usize {
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).unwrap();
        headers.push(byte[0]);
        assert!(headers.len() < 8192);
    }
    let headers = String::from_utf8(headers).unwrap();
    let (offset, span) = bulk_request_target(&headers);
    assert!(headers
        .to_ascii_lowercase()
        .contains("authorization: bearer secret-native-token"));
    if let Some(started) = started {
        started.send(()).unwrap();
    }
    if let Some(gate) = gate {
        gate.recv_timeout(Duration::from_secs(2)).unwrap();
    }
    let length = span.map_or(65536, |span| (span.min(1024 * 1024) / 65536).max(1) * 65536);
    let end = (offset + length).min(bytes.len());
    write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",end-offset).unwrap();
    stream.write_all(&bytes[offset..end]).unwrap();
    end - offset
}

/// Keeps the fixture socket open until the test has the bulk reply (or gave up and
/// dropped the sender). The client hashes and parses the body after the last chunk
/// is served; closing the socket on a timer fails that reply as interrupted on a
/// slow runner.
async fn hold_until_settled(
    socket: &mut ServerSocket,
    settled: tokio::sync::oneshot::Receiver<()>,
) {
    tokio::select! {
        _ = settled => {}
        () = async { while socket.next().await.is_some() {} } => {}
    }
}

#[test]
fn bulk_unary_download_keeps_other_rpc_and_socket_read_loop_available() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let bytes = Arc::new(
        serde_json::to_vec(
            &json!([{"id":"project.bulk","cwd":"/fixture","name":"x".repeat(1_200_000)}]),
        )
        .unwrap(),
    );
    let data = bytes.clone();
    let (started_tx, started_rx) = mpsc::sync_channel(1);
    let (settled_tx, settled_rx) = tokio::sync::oneshot::channel();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["projects.list", "environment.describe"],
            "host.1",
        )
        .await;
        let request = next(&mut socket).await;
        result(&mut socket, &request, json!({"$bulk":descriptor(&data)})).await;
        let (stream, _) = listener.accept().await.unwrap();
        let (release_tx, release_rx) = mpsc::sync_channel(1);
        let first_bytes = data.clone();
        let first = tokio::task::spawn_blocking(move || {
            http_chunk(
                stream.into_std().unwrap(),
                &first_bytes,
                Some(started_tx),
                Some(release_rx),
            )
        });
        let other = next(&mut socket).await;
        assert_eq!(other["method"], "environment.describe");
        result(&mut socket, &other, json!({"environmentId":"host.1"})).await;
        release_tx.send(()).unwrap();
        let served = first.await.unwrap();
        serve_bulk(&listener, &data, served).await;
        hold_until_settled(&mut socket, settled_rx).await;
    });
    let broker = Arc::new(HostWsBroker::default());
    let route = server.route();
    let call = {
        let broker = broker.clone();
        let route = route.clone();
        thread::spawn(move || {
            broker.request(
                &route,
                "window.a",
                "projects.list",
                json!({}),
                RequestOptions::default(),
            )
        })
    };
    started_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    broker
        .request(
            &route,
            "window.b",
            "environment.describe",
            json!({}),
            RequestOptions::default(),
        )
        .unwrap();
    let reply = call.join().unwrap();
    let _ = settled_tx.send(());
    let reply = reply.unwrap();
    assert_eq!(reply.result[0]["name"].as_str().unwrap().len(), 1_200_000);
    broker.shutdown();
}

/// Reads one chunk request at `offset`, then drops the socket without a response,
/// like a link glitch mid-transfer.
fn http_drop(mut stream: std::net::TcpStream, offset: usize) {
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).unwrap();
        headers.push(byte[0]);
        assert!(headers.len() < 8192);
    }
    let headers = String::from_utf8(headers).unwrap();
    assert_eq!(bulk_request_target(&headers).0, offset);
    let _ = stream.shutdown(std::net::Shutdown::Both);
}

#[test]
fn bulk_transient_chunk_drop_retries_same_offset_and_completes() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let bytes = Arc::new(
        serde_json::to_vec(
            &json!([{"id":"project.bulk","cwd":"/fixture","name":"x".repeat(140_000)}]),
        )
        .unwrap(),
    );
    let data = bytes.clone();
    let (settled_tx, settled_rx) = tokio::sync::oneshot::channel();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let request = next(&mut socket).await;
        result(&mut socket, &request, json!({"$bulk":descriptor(&data)})).await;
        // First attempt at offset 0 glitches; the retry must re-request offset 0.
        let (stream, _) = listener.accept().await.unwrap();
        tokio::task::spawn_blocking(move || http_drop(stream.into_std().unwrap(), 0))
            .await
            .unwrap();
        serve_bulk(&listener, &data, 0).await;
        hold_until_settled(&mut socket, settled_rx).await;
    });
    let broker = HostWsBroker::default();
    let reply = broker.request(
        &server.route(),
        "window.a",
        "projects.list",
        json!({}),
        RequestOptions::default(),
    );
    let _ = settled_tx.send(());
    let reply = reply.unwrap();
    assert_eq!(reply.result[0]["name"].as_str().unwrap().len(), 140_000);
    broker.shutdown();
}

/// A Host from before spans: it refuses the unknown `span` key and serves one chunk otherwise.
fn http_chunk_without_spans(mut stream: std::net::TcpStream, bytes: &[u8]) -> usize {
    stream.set_nonblocking(false).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).unwrap();
        headers.push(byte[0]);
    }
    let (offset, span) = bulk_request_target(&String::from_utf8(headers).unwrap());
    if span.is_some() {
        write!(
            stream,
            "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        return 0;
    }
    let end = (offset + 65536).min(bytes.len());
    write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",end-offset).unwrap();
    stream.write_all(&bytes[offset..end]).unwrap();
    end - offset
}

#[test]
fn bulk_large_result_spans_requests_and_older_hosts_still_complete() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // Over two spans, so two workers run; an older Host refuses every span request.
    let size = 2_500_000;
    for older in [false, true] {
        let bytes = Arc::new(
            serde_json::to_vec(
                &json!([{"id":"project.bulk","cwd":"/fixture","name":"x".repeat(size)}]),
            )
            .unwrap(),
        );
        let data = bytes.clone();
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = requests.clone();
        let (settled_tx, settled_rx) = tokio::sync::oneshot::channel();
        let server = Server::spawn(move |listener| async move {
            let mut socket = accept(&listener).await;
            hello(&mut socket, &["projects.list"], "host.1").await;
            let request = next(&mut socket).await;
            result(&mut socket, &request, json!({"$bulk":descriptor(&data)})).await;
            let mut served = 0;
            while served < data.len() {
                let (stream, _) = listener.accept().await.unwrap();
                counted.fetch_add(1, Ordering::AcqRel);
                let data = data.clone();
                served += tokio::task::spawn_blocking(move || {
                    if older {
                        http_chunk_without_spans(stream.into_std().unwrap(), &data)
                    } else {
                        http_chunk(stream.into_std().unwrap(), &data, None, None)
                    }
                })
                .await
                .unwrap();
            }
            hold_until_settled(&mut socket, settled_rx).await;
        });
        let broker = HostWsBroker::default();
        let reply = broker.request(
            &server.route(),
            "window.a",
            "projects.list",
            json!({}),
            RequestOptions::default(),
        );
        let _ = settled_tx.send(());
        assert_eq!(
            reply.unwrap().result[0]["name"].as_str().unwrap().len(),
            size
        );
        let made = requests.load(Ordering::Acquire);
        if older {
            // One 64 KiB request per chunk, plus at most one refused span per worker.
            assert!(made >= bytes.len().div_ceil(65536), "{made}");
        } else {
            // 1 MiB spans: three requests instead of 39 chunks.
            assert_eq!(made, 3);
        }
        broker.shutdown();
    }
}

#[test]
fn bulk_download_deadline_scales_with_size_and_stops_at_descriptor_expiry() {
    let now = Instant::now();
    let small = json!({"totalBytes":1024,"expiresAt":bulk::millis() + 600_000});
    let large = json!({"totalBytes":32 * 1024 * 1024,"expiresAt":bulk::millis() + 600_000});
    let capped = json!({"totalBytes":32 * 1024 * 1024,"expiresAt":bulk::millis() + 20_000});
    let original = now + Duration::from_secs(12);
    // A small result keeps the original deadline; a large one gets minutes, not seconds.
    assert!(bulk::download_deadline(&small, original) < now + Duration::from_secs(20));
    assert!(bulk::download_deadline(&large, original) > now + Duration::from_secs(100));
    // Never past the descriptor's own expiry, and never earlier than the original deadline.
    assert!(bulk::download_deadline(&capped, original) < now + Duration::from_secs(21));
    assert_eq!(bulk::download_deadline(&json!({}), original), original);
}

#[test]
fn bulk_persistent_chunk_failure_stops_after_bounded_attempts() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let bytes = Arc::new(
        serde_json::to_vec(
            &json!([{"id":"project.bulk","cwd":"/fixture","name":"x".repeat(140_000)}]),
        )
        .unwrap(),
    );
    let data = bytes.clone();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["projects.list"], "host.1").await;
        let request = next(&mut socket).await;
        result(&mut socket, &request, json!({"$bulk":descriptor(&data)})).await;
        // Exactly three attempts (first try plus two retries), all at offset 0.
        for _ in 0..3 {
            let (stream, _) = listener.accept().await.unwrap();
            tokio::task::spawn_blocking(move || http_drop(stream.into_std().unwrap(), 0))
                .await
                .unwrap();
        }
        let _ = time::timeout(Duration::from_millis(150), socket.next()).await;
    });
    let broker = HostWsBroker::default();
    let outcome = broker.request(
        &server.route(),
        "window.a",
        "projects.list",
        json!({}),
        RequestOptions::default(),
    );
    assert!(outcome.is_err());
    broker.shutdown();
}

#[test]
fn bulk_hash_and_environment_mismatch_are_rejected() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let bytes = Arc::new(serde_json::to_vec(&json!({"value":"fixture"})).unwrap());
    let data = bytes.clone();
    let mut host_descriptor = descriptor(&bytes);
    host_descriptor["sha256"] = json!("0".repeat(64));
    let reference = host_descriptor.clone();
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(&mut socket, &["subscriptions.open"], "host.1").await;
        let open = next(&mut socket).await;
        result(
            &mut socket,
            &open,
            json!({"subscriptionId":open["params"]["subscriptionId"],"streamId":"stream.bulk"}),
        )
        .await;
        socket.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
            "subscriptionId":open["params"]["subscriptionId"],"streamId":"stream.bulk","cursor":{"epoch":"epoch.1","sequence":0},"kind":"snapshot","data":reference}}).to_string().into())).await.unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        tokio::task::spawn_blocking(move || {
            http_chunk(stream.into_std().unwrap(), &data, None, None)
        })
        .await
        .unwrap();
        let _ = time::timeout(Duration::from_millis(100), socket.next()).await;
    });
    let route = server.route();
    let broker = HostWsBroker::default();
    let (tx, rx) = mpsc::channel();
    broker
        .attach(
            &route,
            "window.a",
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .unwrap();
    broker
        .request(
            &route,
            "window.a",
            "subscriptions.open",
            json!({"subscriptionId":"logical.bulk","target":{"kind":"environment"}}),
            RequestOptions::default(),
        )
        .unwrap();
    loop {
        if matches!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            NativeEvent::Subscription { .. }
        ) {
            break;
        }
    }
    let mut wrong = host_descriptor.clone();
    wrong["environmentId"] = json!("other.host");
    assert!(broker.fetch_bulk(&route, "window.a", &wrong, None).is_err());
    assert!(broker
        .fetch_bulk(&route, "window.a", &host_descriptor, None)
        .is_err());
    broker.shutdown();
}

#[test]
fn deferred_bulk_never_discloses_after_tombstone_resync_detach_or_logical_close() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for action in [
        "closed",
        "resync-required",
        "window-detach",
        "logical-close",
        "route-invalidate",
        "post-download-tombstone",
    ] {
        let bytes =
            Arc::new(serde_json::to_vec(&json!({"private":"retired stream bytes"})).unwrap());
        let reference = descriptor(&bytes);
        let host_reference = reference.clone();
        let data = bytes.clone();
        let (started_tx, started_rx) = mpsc::sync_channel(1);
        let (release_tx, release_rx) = mpsc::sync_channel(1);
        let (retire_tx, retire_rx) = tokio::sync::oneshot::channel();
        let (done_tx, mut done_rx) = tokio::sync::oneshot::channel();
        let server = Server::spawn(move |listener| async move {
            let mut socket = accept(&listener).await;
            hello(
                &mut socket,
                &["subscriptions.open", "subscriptions.close"],
                "host.1",
            )
            .await;
            let open = next(&mut socket).await;
            let wire = open["params"]["subscriptionId"].clone();
            result(
                &mut socket,
                &open,
                json!({"subscriptionId":wire,"streamId":"stream.bulk"}),
            )
            .await;
            socket.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
                "subscriptionId":wire,"streamId":"stream.bulk","cursor":{"epoch":"epoch.1","sequence":0},"kind":"snapshot","data":host_reference}}).to_string().into())).await.unwrap();
            let (stream, _) = listener.accept().await.unwrap();
            let http = tokio::task::spawn_blocking(move || {
                http_chunk(
                    stream.into_std().unwrap(),
                    &data,
                    Some(started_tx),
                    Some(release_rx),
                )
            });
            let kind = retire_rx.await.unwrap();
            if matches!(kind, "closed" | "resync-required") {
                socket.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
                    "subscriptionId":wire,"streamId":"stream.bulk","cursor":{"epoch":"epoch.1","sequence":1},"kind":kind}}).to_string().into())).await.unwrap();
            }
            loop {
                tokio::select! {
                    _=&mut done_rx=>break,
                    frame=socket.next()=>{
                        let Some(Ok(Message::Text(text)))=frame else {break;};
                        let request:Value=serde_json::from_str(&text).unwrap();
                        let value=if request["method"]=="subscriptions.open" {json!({"subscriptionId":request["params"]["subscriptionId"],"streamId":"stream.refreshed"})}else{json!({"accepted":true})};
                        result(&mut socket,&request,value).await;
                    }
                }
            }
            http.await.unwrap();
        });
        let broker = Arc::new(HostWsBroker::default());
        let route = server.route();
        let (tx, rx) = mpsc::channel();
        broker
            .attach(
                &route,
                "window.a",
                Arc::new(move |event| {
                    let _ = tx.send(event);
                }),
            )
            .unwrap();
        broker.attach(&route, "window.b", Arc::new(|_| {})).unwrap();
        broker
            .request(
                &route,
                "window.a",
                "subscriptions.open",
                json!({"subscriptionId":"logical.bulk","target":{"kind":"environment"}}),
                RequestOptions::default(),
            )
            .unwrap();
        loop {
            if matches!(
                rx.recv_timeout(Duration::from_secs(2)).unwrap(),
                NativeEvent::Subscription { .. }
            ) {
                break;
            }
        }
        assert!(broker
            .fetch_bulk(&route, "window.b", &reference, None)
            .is_err());
        let mut changed = reference.clone();
        changed["totalBytes"] = json!(bytes.len() + 1);
        assert!(broker
            .fetch_bulk(&route, "window.a", &changed, None)
            .is_err());
        let other_route = NativeRoute::new(
            "machine.1",
            "host.1",
            &server.endpoint,
            "replacement-token",
            "principal.2",
        )
        .unwrap();
        assert!(broker
            .fetch_bulk(&other_route, "window.a", &reference, None)
            .is_err());
        let pending = {
            let broker = broker.clone();
            let route = route.clone();
            let reference = reference.clone();
            thread::spawn(move || broker.fetch_bulk(&route, "window.a", &reference, None))
        };
        started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(bulk::in_flight(), (1, bytes.len()));
        if action == "post-download-tombstone" {
            release_tx.send(()).unwrap();
            let completed = pending.join().unwrap().unwrap();
            assert_eq!(
                bulk::in_flight(),
                (1, bytes.len()),
                "decoded result must retain its disclosure budget"
            );
            retire_tx.send("closed").unwrap();
            loop {
                if let NativeEvent::Subscription { event, .. } =
                    rx.recv_timeout(Duration::from_secs(2)).unwrap()
                {
                    if event["params"]["kind"] == "closed" {
                        break;
                    }
                }
            }
            assert!(completed.disclose().is_err());
            assert_eq!(bulk::in_flight(), (0, 0));
            let _ = done_tx.send(());
            broker.shutdown();
            continue;
        }
        retire_tx.send(action).unwrap();
        match action {
            "closed" | "resync-required" => loop {
                if let NativeEvent::Subscription { event, .. } =
                    rx.recv_timeout(Duration::from_secs(2)).unwrap()
                {
                    if event["params"]["kind"] == action {
                        break;
                    }
                }
            },
            "window-detach" => broker.detach("window.a"),
            "logical-close" => {
                broker
                    .request(
                        &route,
                        "window.a",
                        "subscriptions.close",
                        json!({"subscriptionId":"logical.bulk"}),
                        RequestOptions::default(),
                    )
                    .unwrap();
            }
            _ => broker.invalidate_machine("machine.1"),
        }
        assert_eq!(
            bulk::in_flight(),
            (1, bytes.len()),
            "revocation released a still-running I/O budget: {action}"
        );
        release_tx.send(()).unwrap();
        assert!(
            pending
                .join()
                .unwrap()
                .and_then(PendingBulk::disclose)
                .is_err(),
            "{action}"
        );
        assert_eq!(bulk::in_flight(), (0, 0));
        let _ = done_tx.send(());
        broker.shutdown();
    }
}

#[test]
fn resource_retirement_fences_cross_window_stateful_unary_without_claiming_not_sent() {
    let _serial = BULK_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for mode in 0..4 {
        let before_descriptor = mode == 0;
        let bytes = Arc::new(serde_json::to_vec(&json!({"messages":[],"revision":1})).unwrap());
        let reference = descriptor(&bytes);
        let data = bytes.clone();
        let (retire_tx, retire_rx) = tokio::sync::oneshot::channel();
        let (done_tx, mut done_rx) = tokio::sync::oneshot::channel();
        let (request_tx, request_rx) = mpsc::sync_channel(1);
        let (started_tx, started_rx) = mpsc::sync_channel(1);
        let (release_tx, release_rx) = mpsc::sync_channel(1);
        let server = Server::spawn(move |listener| async move {
            let mut socket = accept(&listener).await;
            hello(
                &mut socket,
                &[
                    "subscriptions.open",
                    "subscriptions.close",
                    "sessions.queue.get",
                ],
                "host.1",
            )
            .await;
            let open = next(&mut socket).await;
            let wire = open["params"]["subscriptionId"].clone();
            result(
                &mut socket,
                &open,
                json!({"subscriptionId":wire,"streamId":"stream.resource"}),
            )
            .await;
            let request = next(&mut socket).await;
            assert_eq!(request["method"], "sessions.queue.get");
            request_tx.send(()).unwrap();
            let http = if before_descriptor {
                None
            } else {
                result(&mut socket, &request, json!({"$bulk":reference.clone()})).await;
                let (stream, _) = listener.accept().await.unwrap();
                Some(tokio::task::spawn_blocking(move || {
                    http_chunk(
                        stream.into_std().unwrap(),
                        &data,
                        Some(started_tx),
                        Some(release_rx),
                    )
                }))
            };
            retire_rx.await.unwrap();
            socket.send(Message::Text(json!({"jsonrpc":"2.0","method":"subscription.event","params":{
                "subscriptionId":wire,"streamId":"stream.resource","cursor":{"epoch":"epoch.1","sequence":0},"kind":"closed"}}).to_string().into())).await.unwrap();
            if before_descriptor {
                result(&mut socket, &request, json!({"$bulk":reference})).await;
            }
            loop {
                tokio::select! {
                    _=&mut done_rx=>break,
                    incoming=listener.accept()=>{let _=incoming;panic!("retired unary descriptor started a new HTTP transfer");},
                    frame=socket.next()=>{
                        let Some(Ok(Message::Text(text)))=frame else {break;};let request:Value=serde_json::from_str(&text).unwrap();
                        result(&mut socket,&request,json!({"accepted":true})).await;
                    }
                }
            }
            if let Some(http) = http {
                http.await.unwrap();
            }
        });
        let broker = Arc::new(HostWsBroker::default());
        let route = server.route();
        let (tx, rx) = mpsc::channel();
        broker
            .attach(
                &route,
                "observer.window",
                Arc::new(move |event| {
                    let _ = tx.send(event);
                }),
            )
            .unwrap();
        broker.request(&route,"observer.window","subscriptions.open",json!({"subscriptionId":"logical.resource","target":{"kind":"session","sessionId":"session.a"}}),RequestOptions::default()).unwrap();
        let call = {
            let broker = broker.clone();
            let route = route.clone();
            thread::spawn(move || {
                broker.request(
                    &route,
                    "writer.window",
                    "sessions.queue.get",
                    json!({"sessionId":"session.a","clientId":"client.a"}),
                    RequestOptions {
                        request_id: Some("queue.resource".into()),
                        ..RequestOptions::default()
                    },
                )
            })
        };
        request_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        if !before_descriptor {
            started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        }
        if mode >= 2 {
            release_tx.send(()).unwrap();
            let downloaded = call.join().unwrap().unwrap();
            assert_eq!(bulk::in_flight(), (1, bytes.len()));
            assert_eq!(
                serde_json::to_value(&downloaded)
                    .unwrap()
                    .as_object()
                    .unwrap()
                    .len(),
                2,
                "private disclosure metadata leaked into the wire reply"
            );
            let projected = if mode == 3 {
                Some(downloaded.clone().into_guarded_result())
            } else {
                None
            };
            retire_tx.send(()).unwrap();
            loop {
                if let NativeEvent::Subscription { event, .. } =
                    rx.recv_timeout(Duration::from_secs(2)).unwrap()
                {
                    if event["params"]["kind"] == "closed" {
                        break;
                    }
                }
            }
            let failure = if let Some((value, guard)) = projected {
                drop(downloaded);
                assert!(value["messages"].is_array());
                let failure = guard.check().unwrap_err();
                drop(guard);
                failure
            } else {
                downloaded.disclose().unwrap_err()
            };
            assert!(failure.uncertain);
            assert!(!failure.unsupported);
            assert_eq!(failure.request_id.as_deref(), Some("queue.resource"));
            assert_eq!(bulk::in_flight(), (0, 0));
            let _ = done_tx.send(());
            broker.shutdown();
            continue;
        }
        retire_tx.send(()).unwrap();
        loop {
            if let NativeEvent::Subscription { event, .. } =
                rx.recv_timeout(Duration::from_secs(2)).unwrap()
            {
                if event["params"]["kind"] == "closed" {
                    break;
                }
            }
        }
        if !before_descriptor {
            assert_eq!(bulk::in_flight(), (1, bytes.len()));
            release_tx.send(()).unwrap();
        }
        let failure = call.join().unwrap().unwrap_err();
        assert!(failure.uncertain);
        assert!(!failure.unsupported);
        assert_eq!(failure.request_id.as_deref(), Some("queue.resource"));
        assert_eq!(bulk::in_flight(), (0, 0));
        let _ = done_tx.send(());
        broker.shutdown();
    }
}

// A native caller enqueues on a runtime worker and then blocks for the reply. The route worker
// it woke sits in that worker's LIFO slot, which other workers cannot steal, so a plain blocking
// wait stranded the socket loop: no reply was read, no Host ping answered, and the Host closed
// the connection while the caller timed out with RPC_WS_INTERRUPTED.
#[test]
fn a_blocking_reply_wait_on_a_runtime_worker_keeps_the_woken_route_task_running() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let (wake_tx, mut wake_rx) = tokio::sync::mpsc::channel::<()>(1);
    let (reply_tx, reply_rx) = mpsc::channel::<()>();
    runtime.spawn(async move {
        while wake_rx.recv().await.is_some() {
            let _ = reply_tx.send(());
        }
    });
    thread::sleep(Duration::from_millis(50));
    let replied = runtime.block_on(async move {
        tokio::spawn(async move {
            wake_tx.try_send(()).unwrap();
            wait_for_reply(&reply_rx, Duration::from_secs(2)).is_ok()
        })
        .await
        .unwrap()
    });
    assert!(
        replied,
        "the woken route task was stranded behind a blocking wait"
    );
}

// Regression for #1845: a lane whose upgrade keeps failing temporarily spends its time in
// retry-wait, where a queued request waited its whole admission budget before the HTTP
// fallback. The broker reports that phase so remote RPC skips the lane.
#[test]
fn a_lane_in_reconnect_backoff_reports_retrying_for_the_http_fallback() {
    // The fixture closes its listener at once, so every dial is refused (temporary).
    let server = Server::spawn(|listener| async move { drop(listener) });
    let route = server.route();
    drop(server);
    let broker = HostWsBroker::default();
    assert!(!broker.route_retrying(&route));
    broker.attach(&route, "window.a", Arc::new(|_| {})).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !broker.route_retrying(&route) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(2));
    }
    assert!(broker.route_retrying(&route));
    broker.shutdown();
}

#[test]
fn detached_consumer_reattaching_immediately_does_not_leak_previous_subscriptions() {
    let closed_tx = Arc::new(Mutex::new(None::<mpsc::SyncSender<String>>));
    let (tx, closed_rx) = mpsc::sync_channel::<String>(4);
    *closed_tx.lock().unwrap() = Some(tx);
    let server = Server::spawn(move |listener| async move {
        let mut socket = accept(&listener).await;
        hello(
            &mut socket,
            &["subscriptions.open", "subscriptions.close"],
            "host.1",
        )
        .await;
        loop {
            let Some(Ok(Message::Text(text))) = socket.next().await else {
                break;
            };
            let Ok(request) = serde_json::from_str::<Value>(&text) else {
                break;
            };
            match request["method"].as_str() {
                Some("subscriptions.open") => {
                    let wire = request["params"]["subscriptionId"]
                        .as_str()
                        .unwrap_or("")
                        .to_owned();
                    result(
                        &mut socket,
                        &request,
                        json!({"subscriptionId": wire, "streamId": format!("stream-{wire}")}),
                    )
                    .await;
                }
                Some("subscriptions.close") => {
                    let wire = request["params"]["subscriptionId"]
                        .as_str()
                        .unwrap_or("")
                        .to_owned();
                    result(&mut socket, &request, json!({"accepted": true})).await;
                    if let Some(sender) = closed_tx.lock().unwrap().as_ref() {
                        let _ = sender.try_send(wire);
                    }
                }
                _ => {}
            }
        }
    });
    let route = server.route();
    let broker = HostWsBroker::default();
    // Keep a sibling consumer attached so detaching `window.main` keeps the physical pipe alive.
    broker
        .attach(&route, "window.keep", Arc::new(|_| {}))
        .unwrap();
    broker
        .attach(&route, "window.main", Arc::new(|_| {}))
        .unwrap();
    broker
        .request(
            &route,
            "window.main",
            "subscriptions.open",
            json!({"subscriptionId":"sub.old","target":{"kind":"project","projectId":"p.1"}}),
            RequestOptions::default(),
        )
        .unwrap();
    // Immediately detach and re-attach the same window label before the worker wakes up.
    broker.detach_machine("machine.1", "window.main");
    broker
        .attach(&route, "window.main", Arc::new(|_| {}))
        .unwrap();
    // Opening a fresh subscription on the new attachment must retire the old one on upstream
    // and never collide with the detached runtime's member ID.
    broker
        .request(
            &route,
            "window.main",
            "subscriptions.open",
            json!({"subscriptionId":"sub.old","target":{"kind":"project","projectId":"p.2"}}),
            RequestOptions::default(),
        )
        .unwrap();
    assert!(
        closed_rx.recv_timeout(Duration::from_secs(2)).is_ok(),
        "detached consumer's old subscription was leaked after immediate re-attach"
    );
    broker.shutdown();
}
